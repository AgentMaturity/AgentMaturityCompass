/** An ordinary browser chat in this process: `amc acp` as Studio starts it for a signed-in person, with the stand-in AI. */
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAcpStdio, type AcpStdioInit } from "../../src/acp/acpStdioMain.js";
import { STUB_PROVIDER_ID } from "../../src/agent/stubProvider.js";
import { initBudgets } from "../../src/budgets/budgets.js";
import { initActionPolicy } from "../../src/governor/actionPolicyEngine.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { readEventPayload } from "../../src/session/eventPayload.js";
import { readNativeSessionEvents } from "../../src/session/readNativeSessionEvents.js";
import { NativeTaskDescriptors, nativeTaskId, type NativeTaskDescriptor } from "../../src/studio/nativeTaskDescriptors.js";
import { initToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import type { EvidenceEvent } from "../../src/types.js";
import { initWorkspace } from "../../src/workspace.js";
import { changeAboutYou, readAboutYou, type AboutYou, type AboutYouKind } from "../../src/you/aboutYouStore.js";
import { addLines } from "../../src/you/aboutYouLines.js";
import { trustFolderForTest } from "./trustFolder.js";

export const PERSON = "3f0c2a52-6d1f-4c0a-9a53-0f3c5f1d2b77";

/** A project a person trusts, ready for file tools and approvals. */
export function chatProject(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-chat-")));
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  trustFolderForTest(dir);
  initActionPolicy(dir); initToolsConfig(dir); initBudgets(dir, "default");
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  return dir;
}

export interface BrowserChat {
  readonly sessionId: string;
  readonly call: (method: string, params: unknown) => Promise<{ result?: Record<string, unknown>; error?: { message?: string } }>;
  /** Send one message and wait for the answer. */
  readonly say: (text: string) => Promise<void>;
  readonly close: () => Promise<void>;
}

export async function browserChat(workspace: string, home: string, init: Partial<AcpStdioInit> = {}): Promise<BrowserChat> {
  const stdin = new EventEmitter();
  const waiting = new Map<number, (frame: Awaited<ReturnType<BrowserChat["call"]>>) => void>();
  const handle = startAcpStdio({ workspace, agentId: "default", providerId: STUB_PROVIDER_ID, systemPrompt: "Test chat.", tools: "none",
    credentialsMode: "operator-only", credentialsHome: home, initiator: `LOCAL_USER:${PERSON}`, stdin,
    stdout: { write: bytes => {
      const { id, method, ...frame } = JSON.parse(bytes.toString("utf8")) as { id?: number; method?: string };
      if (id !== undefined && method === undefined) waiting.get(id)?.(frame);
      return true;
    } },
    stderr: { write: () => true }, ...init });
  let next = 0;
  // No vi.waitFor: with a stopped clock it moves the time on at every look.
  const call: BrowserChat["call"] = (method, params) => new Promise(resolve => {
    const id = ++next;
    waiting.set(id, resolve);
    stdin.emit("data", Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`));
  });
  const must = async (method: string, params: unknown) => {
    const frame = await call(method, params);
    if (frame.error !== undefined) throw new Error(`${method}: ${frame.error.message ?? "refused"}`);
    return frame.result ?? {};
  };
  await must("initialize", { protocolVersion: 1, clientCapabilities: {} });
  const sessionId = (await must("session/new", { cwd: workspace, mcpServers: [] })).sessionId as string;
  return { sessionId, call, say: async text => { await must("session/prompt", { sessionId, prompt: [{ type: "text", text }] }); }, close: () => handle.close() };
}

/** The signed description Studio keeps of a browser chat. Its number is the one that the page knows. */
export function chatNumber(workspace: string, sessionId: string | null, person = PERSON, more: Partial<NativeTaskDescriptor> = {}): string {
  const principalId = `session:LOCAL_USER:${person}`, clientRequestId = randomUUID(), taskId = nativeTaskId(principalId, clientRequestId), now = Date.now();
  const store = new NativeTaskDescriptors(workspace);
  store.lock(() => store.write({ kind: "amc/studio-native-task/v1", taskId, principalId, agentId: "default", demo: false, sessionId, provider: "stub", model: null, tools: "none", toolsDigest: null,
    maxSteps: 4, maxTokens: 512, createdAt: now, updatedAt: now, revision: 1, pendingTurn: false, closed: false,
    submissions: [{ clientRequestId, bodyHash: "b".repeat(64), revision: 1 }], ...more }));
  return taskId;
}

/** Lines the person wrote, straight into their file. */
export function tellAmc(home: string, person: string, lines: readonly { readonly kind: AboutYouKind; readonly text: string }[]): AboutYou {
  return changeAboutYou(person, value => addLines(value, lines, "you"), { amcHome: home });
}
export function toldAmc(home: string, person = PERSON): AboutYou {
  const value = readAboutYou(person, { amcHome: home });
  if (value === "damaged") throw new Error("damaged");
  return value;
}

export function rowText(workspace: string, row: EvidenceEvent): string {
  const read = readEventPayload(workspace, row);
  if (read.status !== "ok") throw new Error(`payload ${read.status}`);
  return read.bytes.toString("utf8");
}
/** Every message the AI got from the person's side of the chat, the runtime snapshots among them, in order. */
export function givenMessages(workspace: string, sessionId: string): string[] {
  return readNativeSessionEvents(workspace, sessionId).filter(row => row.event_type === "user/message").map(row => rowText(workspace, row));
}
