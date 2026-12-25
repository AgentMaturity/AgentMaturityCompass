import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { assertNoOwner } from "../auth/firstPerson.js";
import { takeStartCode } from "../auth/startCodes.js";
import { directSameOrigin, mayStartHere } from "./startLink.js";
import { initUsersConfigAsync } from "../auth/authApi.js";
import { issueOwnerLink } from "../auth/ownerLink.js";
import { passwordPolicyProblem } from "../auth/passwordHash.js";
import { assertNewUsername } from "../auth/userSchema.js";
import { getMode } from "../mode/mode.js";
import { sha256Hex } from "../utils/hash.js";

const claim = z.object({ code: z.string().max(256), username: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(1024) }).strict();
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const linkRefused = { status: 403, body: { error: "This link has done its work. Type amc account again." } };
const windowRefused = { status: 403, body: { error: "First account setup is unavailable or the code is invalid. Check the window that started Studio." } };
const invalid = { status: 400, body: { error: "Check the setup code, username and password. Use a password of at least 12 characters." } };

export interface FirstOwnerChannel {
  firstOwnerTerminal?: (code: string, expiresAtMs: number) => void;
  firstOwnerResult?: (created: boolean) => void;
  consumeFirstOwnerPermit?: () => true;
}

/** Forward only the first account callbacks across the listener boundary. */
export function firstOwnerChannel({ firstOwnerTerminal, firstOwnerResult, consumeFirstOwnerPermit }: FirstOwnerChannel): FirstOwnerChannel {
  return { firstOwnerTerminal, firstOwnerResult, consumeFirstOwnerPermit };
}

/** Scoped to one listening Studio instance. Only the local parent receives the raw code, never an HTTP response. */
export function firstOwnerSetup(options: FirstOwnerChannel & {
  workspace: string; address: string; port: number; allowed: () => boolean;
}) {
  const { workspace, address, port, allowed } = options;
  const refused = options.firstOwnerTerminal || options.consumeFirstOwnerPermit ? windowRefused : linkRefused;
  let closed = false;
  const available = () => {
    if (closed) return false;
    try {
      assertNoOwner(workspace);
      if (loopback.has(address) && allowed() && getMode(workspace) === "owner") return true;
    } catch { /* an unreadable workspace never gets a claim */ }
    closed = true;
    return false;
  };
  const deadline = Date.now() + 10 * 60_000;
  let digest: Buffer | undefined;
  let creating = false;
  if (options.firstOwnerTerminal && available()) {
    const code = randomBytes(24).toString("base64url");
    digest = Buffer.from(sha256Hex(code), "hex");
    options.firstOwnerTerminal(code, deadline);
  }
  return async (req: IncomingMessage, read: () => Promise<string>) => {
    const host = req.headers.host;
    const direct = loopback.has(req.socket.remoteAddress ?? "") &&
      [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host ?? "") &&
      !Object.keys(req.headers).some(key => key === "forwarded" || key.startsWith("x-forwarded-"));
    // A second window may open while publication is signing its two records.
    // Do not inspect a partially published account or offer another claim.
    const open = !creating && direct && available();
    const expired = Date.now() >= deadline;
    if (expired) digest = undefined;
    if (req.method === "GET") {
      if (creating) return { status: 200, body: { setup: direct ? "creating" : "closed" } };
      const fallback = options.consumeFirstOwnerPermit ? "desktop-restart" : "command";
      return { status: 200, body: { setup: open ? (digest ? "terminal-code" : fallback) : "closed" } };
    }
    if (!open || req.method !== "POST") return refused;
    if (expired && options.consumeFirstOwnerPermit) {
      return { status: 403, body: { error: "Your setup code expired. Close and reopen AMC to get a new code." } };
    }
    if (!directSameOrigin(req, port)) return refused;
    const parsed = claim.safeParse(JSON.parse(await read()));
    if (!parsed.success) return invalid;
    const { username, password, code } = parsed.data;
    const desktop = !!digest && timingSafeEqual(digest, Buffer.from(sha256Hex(code), "hex"));
    if (!desktop && (options.firstOwnerTerminal || options.consumeFirstOwnerPermit || !mayStartHere({workspace, host: address}))) return refused;
    try { assertNewUsername(username); } catch { return invalid; }
    if (passwordPolicyProblem(password, username)) return invalid;
    // Consume synchronously before signing. The account writer checks the guard again inside its publication lock.
    if (creating || !available() || (!desktop && !takeStartCode(workspace, "owner", code))) return refused;
    digest = undefined;
    creating = true;
    const assertAuthorized = () => {
      if (!available() || (desktop ? Date.now() >= deadline : !mayStartHere({workspace, host: address}))) throw new Error("First account setup closed");
    };
    try {
      // A desktop launcher can require a single persistent setup permit across restarts.
      // The permit callback receives no credentials. Fail closed before writing an account.
      if (options.consumeFirstOwnerPermit) {
        assertAuthorized();
        if (options.consumeFirstOwnerPermit() !== true) throw new Error("First account setup closed");
      }
      const { owner } = await initUsersConfigAsync({ workspace, username, password }, { assertAuthorized, actor: { kind: "terminal-code" } });
      issueOwnerLink({ root: workspace, kind: "workspace", userId: owner.userId, username: owner.username }, code);
    } catch {
      closed = desktop;
      options.firstOwnerResult?.(false);
      return refused;
    } finally {
      creating = false;
    }
    // The launcher may clear its code only after both publications. Spending
    // the permit alone does not establish that the operator can finish pairing.
    closed = true;
    options.firstOwnerResult?.(true);
    return { status: 201, body: { created: true } };
  };
}
