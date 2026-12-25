import type { IncomingMessage } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { handleComplianceRoute } from "../../src/api/complianceRouter.js";
import { createSession, listVerifiedUsers, usersConfigPath } from "../../src/auth/authApi.js";
import { createSigningThrottle } from "../../src/studio/loginThrottle.js";
import type { SigningRequest } from "../../src/studio/studioPassword.js";
import type { ListPreview, ListSigned } from "../../src/rules/listChange.js";
import type { RulesView } from "../../src/rules/listView.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { startingToolsConfig, withWorkingYes } from "../../src/setup/startingRules.js";
import { defaultActionPolicy, initActionPolicy } from "../../src/governor/actionPolicyEngine.js";
import { initToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../../src/toolhub/toolsSchema.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { initWorkspace } from "../../src/workspace.js";
import { callRoute } from "./routeCall.js";

const ROUTE = "/api/v1/policy/ai-rules", dirs: string[] = [];
// A page uses the same signed-in session for a preview and its confirmation.
const sessions = new Map<string, { userId: string; token: string }>();
export const removeFolders = (): void => { sessions.clear(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); };

/** A new folder under the working rules, with this list of tools. */
export function folder(list: ToolsConfig = startingToolsConfig()): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-ai-rules-")));
  dirs.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  initActionPolicy(dir, withWorkingYes(defaultActionPolicy()));
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
  initToolsConfig(dir, list);
  return dir;
}

export interface Answer<T> { readonly status: number; readonly code?: string; readonly error?: string; readonly data?: T }
/** Every owner of these folders has this one. */
export const PASSWORD = "a long password for a test";
const throttle = createSigningThrottle();
/** The first owner with an account, signed in on this computer, as Studio hands the request on. */
function signedIn(dir: string, req: IncomingMessage): SigningRequest | undefined {
  const user = existsSync(usersConfigPath(dir)) ? listVerifiedUsers(dir).users.find(({ status, roles }) => status === "ACTIVE" && roles.includes("OWNER")) : undefined;
  if (user === undefined) return undefined;
  const prior = sessions.get(dir);
  const token = prior?.userId === user.userId ? prior.token : createSession({ workspace: dir, user }).token;
  sessions.set(dir, { userId: user.userId, token });
  Object.assign(req, { headers: { cookie: `amc_session=${token}` }, socket: { localAddress: "127.0.0.1" } });
  return { req, workspace: dir, clientIp: "127.0.0.1", trustForwarded: false, signingThrottle: throttle, auth: { isAdmin: false, agentId: null, userId: user.userId, sessionAuthSource: "LOCAL_USER" } };
}
export const route = async <T>(dir: string, method: string, body?: unknown, ownerId?: string, stillOwner = () => true): Promise<Answer<T>> => {
  const { status, json } = await callRoute((path, verb, req, res, workspace) => {
    const signing = signedIn(dir, req);
    return handleComplianceRoute(path, verb, req, res, workspace, stillOwner, ownerId ?? signing?.auth.userId ?? "owner-1", signing);
  }, dir, method, ROUTE, body);
  return { status, ...(json as object) } as Answer<T>;
};
export const view = async (dir: string): Promise<RulesView> => (await route<RulesView>(dir, "GET")).data!;
export const press = (dir: string, change: unknown, more: Record<string, unknown> = {}): Promise<Answer<ListPreview | ListSigned>> => route(dir, "POST", { change, ...more });
/** Reads what changes, confirms every point, and signs exactly that. */
export async function sign(dir: string, change: unknown): Promise<ListSigned> {
  const seen = await press(dir, change);
  expect(seen, JSON.stringify(seen)).toMatchObject({ status: 200, data: { signed: false } });
  const signed = await press(dir, change, { approve: seen.data!.digest, confirmed: seen.data!.weaker, ...(seen.data!.password ? { password: PASSWORD } : {}) });
  expect(signed, JSON.stringify(signed)).toMatchObject({ status: 201, data: { signed: true, digest: seen.data!.digest } });
  return signed.data as ListSigned;
}
export const refused = ({ status, code, error }: Answer<unknown>) => [status, code, error];
export const listText = (dir: string): string => readFileSync(join(dir, ".amc/tools.yaml"), "utf8");
/** Every file under `.amc` with its content and time, to see that nothing was written. */
export const everything = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? everything(join(dir, entry.name))
  : /-(?:shm|wal)$/.test(entry.name) ? [] : [`${join(dir, entry.name)} ${statSync(join(dir, entry.name)).mtimeMs} ${sha256Hex(readFileSync(join(dir, entry.name)))}`]).sort();
