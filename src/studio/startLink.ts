import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { recordChatLink, createTrackedSessionAsync, signInFrom, verifyTrackedSessionToken, revokeSessionByToken } from "../auth/authApi.js";
import { giveSignIn, seenFrom } from "../auth/browserSignIn.js";
import { takeStartCode } from "../auth/startCodes.js";
import { loadLanMode, verifyLanModeSignature } from "../pairing/lanMode.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { managedRequiresPersonConsent } from "../managed/managedFloor.js";
import { agentMarker } from "../vault/operatorContext.js";
import { getMode } from "../mode/mode.js";
import { regulatedWorkspace } from "./regulatedWorkspace.js";
import { verifyTrustConfigSignature } from "../trust/trustConfig.js";
import { verifyAmcConfigSignature } from "../config/amcConfigSignature.js";
import { writeStudioAuditEventAsync } from "./studioAudit.js";

const local = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const input = z.strictObject({ code: z.string().regex(/^[\w-]{32}$/) });
export const linkDone = { ok: false, code: "START_LINK_DONE", error: "This link has done its work. Type amc up for a new one." };

export function mayStartHere(options: { workspace: string; host: string; routerSecret?: string; trustedProxyHops?: number;
  trustedProxyCidrs?: readonly string[]; sessionAuthority?: unknown; hostedTraceIdentity?: unknown }): boolean {
  const { workspace } = options;
  try {
    return !agentMarker() && !process.env.CI && !process.env.GITHUB_ACTIONS && !process.env.AMC_HOST_DIR &&
      process.env.AMC_NO_SIGN !== "1" && local.has(options.host) && options.routerSecret === undefined && !options.sessionAuthority && !options.hostedTraceIdentity &&
      !options.trustedProxyHops && !options.trustedProxyCidrs?.length && !loadLanMode(workspace).enabled &&
      verifyLanModeSignature(workspace).valid && verifyTrustConfigSignature(workspace).valid && verifyAmcConfigSignature(workspace).valid &&
      getMode(workspace) === "owner" && !managedRequiresPersonConsent(loadManagedState()) && !regulatedWorkspace(workspace);
  } catch { return false; }
}

export function sameLinuxUser(table: string, client: number, server: number, uid: number): boolean {
  const port = (address?: string) => parseInt(address?.split(":")[1] ?? "", 16);
  return !table.split("\n").some(line => {
    const fields = line.trim().split(/\s+/);
    return port(fields[1]) === client && port(fields[2]) === server && fields[3] === "01" &&
      !!fields[7] && Number(fields[7]) !== uid;
  });
}

/** The caller sits at this computer and named it by its own address. No program between them says that it forwards. */
export function fromThisComputer(req: IncomingMessage, port: number): boolean {
  const { host } = req.headers;
  return local.has(req.socket.remoteAddress ?? "") && local.has(req.socket.localAddress ?? "") &&
    ["127.0.0.1","[::1]","localhost"].some(name => host === name + ":" + port) &&
    !Object.keys(req.headers).some(name => name === "forwarded" || name.startsWith("x-forwarded-"));
}

export function directSameOrigin(req: IncomingMessage, port: number): boolean {
  if (!fromThisComputer(req, port) || req.headers.origin !== "http://" + req.headers.host ||
    req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json" ||
    (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")) return false;
  if (process.platform === "linux" && req.socket.remotePort && process.getuid) {
    for (const path of ["/proc/net/tcp", "/proc/net/tcp6"]) {
      try { if (!sameLinuxUser(readFileSync(path, "utf8"), req.socket.remotePort, port, process.getuid())) return false; }
      catch { /* In a container the kernel table may be hidden. The one-use code is still required. */ }
    }
  }
  return true;
}

export async function startLink(workspace: string, req: IncomingMessage, res: ServerResponse, read: () => Promise<string>,
  allowed: () => boolean): Promise<{ok:true; kept?:true} | null> {
  let token: string | undefined;
  try {
    if (!directSameOrigin(req, req.socket.localPort!) || !allowed()) return null;
    const { code } = input.parse(JSON.parse(await read()));
    const person = allowed() && takeStartCode(workspace, "chat", code, false);
    if (!person) return null;
    const previous = signInFrom(workspace, req.headers.cookie);
    if (previous && verifyTrackedSessionToken({ workspace, token: previous }).ok) return takeStartCode(workspace, "chat", code) ? { ok: true, kept: true } : null;
    const session = await createTrackedSessionAsync({ workspace, userId: person.userId, username: person.username, roles: ["OPERATOR"],
      scope: "this_computer", authSource: "LOCAL_USER", passwordChangedTs: person.passwordChangedTs, seen: seenFrom(req) });
    token = session.token;
    if (!takeStartCode(workspace, "chat", code)) return null;
    if (person.namedTs !== undefined) await recordChatLink(workspace, person.userId);
    await writeStudioAuditEventAsync({ workspace, auditType: "HUMAN_LOGIN_SUCCESS", severity: "LOW",
      payload: { username: person.username, userId: person.userId, scope: "this_computer" } });
    if (!allowed() || !verifyTrackedSessionToken({ workspace, token, acceptScope: "this_computer" }).ok) return null;
    giveSignIn(workspace, req, res, token, 28800);
    token = undefined;
    return { ok: true };
  } catch { return null; }
  finally { if (token) revokeSessionByToken({workspace, token}); }
}
