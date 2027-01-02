import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { admitLiveText, liveTextNotifier, type LiveTextNotice } from "../src/acp/acpLiveText.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";
import * as searches from "../src/tools/companySearch.js";
import { startAcpStdio } from "../src/acp/acpStdioMain.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { NativeTaskDescriptors, nativeTaskId, taskBodyHash } from "../src/studio/nativeTaskDescriptors.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";

/** The runtime side of live words (amc-live-text-v1), in-process over memory pipes: who gets them, and in which form. */
type Frame = { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: unknown };
let workspace: string, home: string;

beforeEach(() => {
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", `live-text-${randomUUID()}`);
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-live-text-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-live-text-home-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
}, 60_000);
afterEach(() => {
  lockVault(workspace);
  rmSync(workspace, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/** One chat message over a real connection: every frame up to its reply, and the signed live-text rows of the session. */
async function answer(client: Record<string, unknown>, launch: Partial<Parameters<typeof startAcpStdio>[0]> = {}) {
  const stdin = new EventEmitter(), frames: Frame[] = [];
  const handle = startAcpStdio({ workspace, agentId: "default", providerId: "stub", systemPrompt: "s", tools: "none",
    credentialsMode: "operator-only", credentialsHome: home, stdin, stderr: { write: () => true }, ...launch,
    stdout: { write: bytes => { frames.push(JSON.parse(bytes.toString("utf8")) as Frame); return true; } } });
  const call = async (id: number, method: string, params: unknown): Promise<Frame> => {
    stdin.emit("data", Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`));
    await vi.waitFor(() => expect(frames.some(frame => frame.id === id)).toBe(true), { timeout: 60_000, interval: 20 });
    return frames.find(frame => frame.id === id)!;
  };
  try {
    await call(1, "initialize", { protocolVersion: 1, clientCapabilities: { _meta: { "dev.agentmaturity.amc": client } } });
    const sessionId = (await call(2, "session/new", { cwd: workspace, mcpServers: [] })).result!.sessionId as string;
    expect((await call(3, "session/prompt", { sessionId, prompt: [{ type: "text", text: '{"stubReply":"Two words."}' }] })).result?.stopReason).toBe("end_turn");
    const signed = readNativeSessionEvents(workspace, sessionId).filter(row => row.meta_json.includes("LIVE_TEXT_COMMITTED")).length;
    return { sessionId, signed, frames };
  } finally { await handle.close(); }
}
const live = (frames: readonly Frame[]) => frames.filter(frame => frame.method === "_amc/session/live_text");

describe("live words from the runtime", () => {
  it("go to a client that asked for them, before the answer's reply, each piece signed first", async () => {
    const { sessionId, signed, frames } = await answer({ liveText: "amc-live-text-v1" });
    const headerEventId = expect.any(String) as string;
    expect(live(frames).map(frame => frame.params)).toEqual([
      { sessionId, headerEventId, text: "Sample only. No AI model ran.\n\nTwo words." },
      { sessionId, headerEventId, end: { truncated: false } }
    ]);
    expect(signed).toBe(1);
    expect(frames.findIndex(frame => frame.id === 3)).toBeGreaterThan(frames.lastIndexOf(live(frames).at(-1)!));
  }, 60_000);

  it("are not made for a client that did not ask, nor for a task that runs in the background", async () => {
    for (const client of [{}, { liveText: true }, { liveText: "amc-live-text-v2" }]) {
      const { signed, frames } = await answer(client);
      expect([live(frames).length, signed], JSON.stringify(client)).toEqual([0, 0]);
    }
    // Studio signs a record of the task before it starts the worker; without one the worker refuses.
    const clientRequestId = randomUUID(), principalId = "session:LOCAL_USER:tester", taskId = nativeTaskId(principalId, clientRequestId);
    new NativeTaskDescriptors(workspace).write({ kind: "amc/studio-native-task/v1", taskId, principalId, agentId: "default", demo: false, sessionId: null,
      provider: "stub", model: null, tools: "none", toolsDigest: null, detached: true, maxSteps: 2, maxTokens: 512, createdAt: 1, updatedAt: 1, revision: 1,
      pendingTurn: true, closed: false, submissions: [{ clientRequestId, revision: 1, bodyHash: taskBodyHash({}) }] });
    const background = await answer({ liveText: "amc-live-text-v1" }, { detachedTask: taskId, steeringTaskId: taskId, initiator: "LOCAL_USER:tester", maxRetries: "0" });
    expect([live(background.frames).length, background.signed]).toEqual([0, 0]);
  }, 120_000);
});

describe("the notice", () => {
  const event = { sessionId: "s1", headerEventId: "h1", trust: "provisional" as const };

  it("is cut so that every frame stays small, and never inside a character", () => {
    const sent: LiveTextNotice[] = [], text = `${"a".repeat(65_535)}😀${"ü".repeat(70_000)}\n`;
    liveTextNotifier((_method, notice) => sent.push(notice))({ ...event, kind: "text", text });
    expect(sent.map(notice => "text" in notice ? notice.text : "").join("")).toBe(text);
    expect(sent).toHaveLength(3);
    for (const notice of sent) expect(notice).toEqual(admitLiveText(JSON.parse(JSON.stringify(notice))));
    expect("text" in sent[0]! && sent[0].text.endsWith("😀")).toBe(true);
  });

  it("says how a request ended", () => {
    const sent: unknown[] = [], notify = liveTextNotifier((_method, notice) => sent.push(JSON.parse(JSON.stringify(notice))));
    notify({ ...event, kind: "end", truncated: false });
    notify({ ...event, kind: "end", truncated: true, mismatch: true, failed: true });
    expect(sent).toEqual([{ sessionId: "s1", headerEventId: "h1", end: { truncated: false } },
      { sessionId: "s1", headerEventId: "h1", end: { truncated: true, mismatch: true, failed: true } }]);
    expect(sent.map(admitLiveText)).toEqual(sent);
  });

  it("is refused when it is not in this form", () => {
    for (const bad of [null, "text", {}, { sessionId: "s1", headerEventId: "h1" }, { sessionId: "s1", headerEventId: "h1", text: 1 },
      { sessionId: "", headerEventId: "h1", text: "a" }, { sessionId: "s1", headerEventId: "h1", text: "a", end: { truncated: false } }]) expect(admitLiveText(bad)).toBeNull();
  });
});

it("opens the saved keys anew for each search while the store stays locked", async () => {
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  const config = loadToolsConfig(workspace);
  initToolsConfig(workspace, { ...config, tools: { ...config.tools, allowedTools: [{ name: "tool_search", actionClass: "READ_ONLY" }] } });
  const file = join(home, ".credentials.yaml");
  vi.stubEnv("AMC_CREDENTIALS_STORE_KEY", undefined);
  vi.stubEnv("AMC_CREDENTIALS_PASSPHRASE_FILE", undefined);
  const writer = new LocalCredentialsService({ projectDir: null, workspace: null, homeDir: home, path: file,
    env: { AMC_VAULT_PASSPHRASE: "another-folder-passphrase" }, watch: false, includeDotenv: false });
  try { await writer.set(credentialRef("TEST_SEARCH_KEY"), "sentinel"); } finally { await writer.close(); }
  const choose = vi.spyOn(searches, "companySearch").mockReturnValue(undefined);
  try {
    const handle = startAcpStdio({ workspace, agentId: "default", providerId: "stub", systemPrompt: "s", tools: "workspace",
      credentialsMode: "operator-only", credentialsHome: home, credentialsFile: file, stdin: new EventEmitter(),
      stderr: { write: () => true }, stdout: { write: () => true } });
    try {
      expect(choose).toHaveBeenCalledWith(workspace, "default", expect.any(Function));
      const open = choose.mock.calls[0]![2];
      const first = open(), next = open();
      expect(first).not.toBe(next);
      for (const keys of [first, next]) {
        expect(keys.locked).not.toBeNull();
        if (keys instanceof LocalCredentialsService) await keys.close();
      }
    } finally { await handle.close(); }
  } finally { choose.mockRestore(); }
});
