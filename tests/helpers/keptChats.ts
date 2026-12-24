/** Chats as AMC leaves them behind, with real signed records: of the browser (with their descriptor) and of the terminal. */
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { addUser, initUsersConfig, listVerifiedUsers } from "../../src/auth/authApi.js";
import type { UserRecord } from "../../src/auth/userSchema.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { SessionService } from "../../src/session/sessionService.js";
import { NativeTaskDescriptors, nativeTaskId, type NativeTaskDescriptor } from "../../src/studio/nativeTaskDescriptors.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { clearAgentMarkersForTest } from "./agentMarkers.js";

/** The folder and the AMC home of the running test. */
export const at = { folder: "", home: "" };
export const COMPUTER_ACCOUNT = userInfo().username;
export const identity = { agentId: "default", harnessVersion: "kept-chats", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") };
const PASSWORD = "Kept-chats-fixture-1";

/** `begun`: when the folder was set up, for chats that are older than today. */
export function ownFolder(begun?: () => number): void {
  beforeEach(() => {
    clearAgentMarkersForTest();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "kept-chats-fixture"); vi.stubEnv("AMC_NO_SIGN", undefined);
    vi.stubEnv("AMC_SESSION_STORE", undefined); vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    at.home = realpathSync(mkdtempSync(join(tmpdir(), "amc-kept-home-")));
    vi.stubEnv("AMC_HOME", at.home);
    at.folder = realpathSync(mkdtempSync(join(tmpdir(), "amc-kept-chats-")));
    during(begun?.(), () => { initWorkspace({ workspacePath: at.folder, trustBoundaryMode: "isolated" }); });
  });
  afterEach(() => {
    lockVault(at.folder); vi.restoreAllMocks(); vi.unstubAllEnvs();
    for (const folder of [at.folder, at.home]) rmSync(folder, { recursive: true, force: true });
  });
}
export function during<T>(time: number | undefined, work: () => T): T {
  if (time === undefined) return work();
  const clock = vi.spyOn(Date, "now").mockReturnValue(time);
  try { return work(); } finally { clock.mockRestore(); }
}

/** The first account of the folder, and more of them. Returns the account number. */
export function account(username: string, roles: UserRecord["roles"] = ["OWNER"], first = true): string {
  const input = { workspace: at.folder, username, password: PASSWORD };
  if (!first) return addUser({ ...input, roles: [...roles] }).userId;
  initUsersConfig(input);
  return accountNumber(username);
}
const accountNumber = (username: string): string => listVerifiedUsers(at.folder).users.find(user => user.username === username)!.userId;

export interface Said { readonly asked: string; readonly answered?: string }
interface Kept { readonly at?: number; readonly closed?: boolean; readonly agentId?: string; readonly sessionId?: string; readonly runtime?: "amc" | "claude" }
/** A finished chat. Returns the number of its session. */
export function terminalChat(said: readonly (string | Said)[], options: Kept = {}): string {
  return during(options.at, () => {
    const session = new SessionService(at.folder, openSessionEventStore(at.folder));
    session.open({ ...identity, agentId: options.agentId ?? "default", sessionId: options.sessionId ?? randomUUID(), ...(options.runtime ? { runtime: options.runtime } : {}) });
    for (const one of said) {
      const { asked, answered = "An answer." } = typeof one === "string" ? { asked: one } : one;
      session.startTurn({ trigger: "user" }); session.recordUserMessage(asked); session.startStep();
      session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: answered, stopReason: "end_turn" });
      session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn();
    }
    if (options.closed) { session.close({ reason: "finished" }); session.disposeWithoutClosing(); } else session.releaseWithoutClosing();
    return session.sessionId!;
  });
}
/** The same, begun in the browser by this account. Returns the number of the chat and of its session. */
export function browserChat(userId: string, said: readonly (string | Said)[], options: Kept & { readonly more?: Partial<NativeTaskDescriptor> } = {}): { readonly taskId: string; readonly sessionId: string } {
  const sessionId = terminalChat(said, options), principalId = `session:LOCAL_USER:${userId}`, clientRequestId = randomUUID(), taskId = nativeTaskId(principalId, clientRequestId);
  during(options.at, () => {
    const descriptors = new NativeTaskDescriptors(at.folder), now = Date.now(), ids = [clientRequestId, ...said.slice(1).map(() => randomUUID())];
    descriptors.lock(() => { descriptors.write({ kind: "amc/studio-native-task/v1", taskId, principalId, agentId: options.agentId ?? "default", demo: false,
      sessionId, provider: "anthropic", model: "claude-opus-5-6", tools: "none", toolsDigest: null, maxSteps: 2, maxTokens: 64, createdAt: now, updatedAt: now,
      revision: ids.length, pendingTurn: false, closed: options.closed === true,
      submissions: ids.map((id, index) => ({ clientRequestId: id, bodyHash: sha256Hex(id), revision: index + 1 })), ...options.more }); });
  });
  return { taskId, sessionId };
}
