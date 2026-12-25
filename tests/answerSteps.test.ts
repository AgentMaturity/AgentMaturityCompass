/** How many steps an answer may take in an editor and in `amc agent-loop run`: 128, and what a recorded chat began with. */
import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { startAcpStdio, type AcpStdioHandle } from "../src/acp/acpStdioMain.js";
import { recordedLoopSteps } from "../src/agent/recordedSteps.js";
import type { AgentRunSummary } from "../src/agent/runReport.js";
import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

interface Frame { readonly id?: number; readonly result?: Record<string, unknown>; readonly error?: { readonly data?: unknown } }
let workspace: string, home: string, cwd: string;
const handles: AcpStdioHandle[] = [];

beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-steps-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-steps-home-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  cwd = process.cwd();
});
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.close();
  process.chdir(cwd);
  lockVault(workspace);
  for (const folder of [workspace, home]) rmSync(folder, { recursive: true, force: true });
});

/** An editor with an AI on this computer. Opening a chat asks the AI nothing. */
async function inEditor<T>(maxSteps: number | undefined, work: (call: (method: string, params: object) => Promise<Frame>) => Promise<T>): Promise<T> {
  const stdin = new EventEmitter(), frames: Frame[] = [];
  const handle = startAcpStdio({ workspace, agentId: "default", providerId: "ollama", model: "a-model", systemPrompt: "You help.", tools: "none",
    credentialsMode: "operator-only", credentialsHome: home, stdin, ...(maxSteps === undefined ? {} : { maxSteps }),
    stdout: { write: bytes => { frames.push(JSON.parse(bytes.toString("utf8")) as Frame); return true; } }, stderr: { write: () => true } });
  handles.push(handle);
  let sequence = 0;
  const call = async (method: string, params: object): Promise<Frame> => {
    const id = ++sequence;
    stdin.emit("data", Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`));
    return vi.waitFor(() => { const frame = frames.find(one => one.id === id); if (!frame) throw new Error("no answer yet"); return frame; }, { timeout: 20_000, interval: 10 });
  };
  await call("initialize", { protocolVersion: 1, clientCapabilities: {} });
  const done = await work(call);
  await handle.close();
  handles.splice(handles.indexOf(handle), 1);
  return done;
}
const scope = () => ({ cwd: workspace, mcpServers: [] });
/** The editor closes and leaves the chat open, so that it can go on later. */
const leave = async (call: (method: string, params: object) => Promise<Frame>, sessionId: string): Promise<void> => { expect((await call("_amc/session/release", { sessionId })).error).toBeUndefined(); };
const begin = (maxSteps?: number): Promise<string> => inEditor(maxSteps, async call => {
  const sessionId = (await call("session/new", scope())).result!.sessionId as string;
  await leave(call, sessionId);
  return sessionId;
});
/** The refusal of the chat, or null when it goes on. */
const goOn = (sessionId: string, maxSteps?: number): Promise<unknown> => inEditor(maxSteps, async call => {
  const { error } = await call("session/load", { sessionId, ...scope() });
  if (error === undefined) await leave(call, sessionId);
  return error?.data ?? null;
});
const CHANGED = { reason: "CONFIGURATION_MISMATCH" };

test("a new chat in an editor has 128 steps and resumes chats with 64 or 8", async () => {
  const chat = await begin(), prior = await begin(64), old = await begin(8), other = await begin(9);
  expect(await goOn(chat, 128)).toBeNull();
  expect(await goOn(chat, 64)).toMatchObject(CHANGED);
  expect(await goOn(prior)).toBeNull();
  expect(await goOn(prior, 64)).toBeNull();
  expect(await goOn(chat, 8)).toMatchObject(CHANGED);
  expect(await goOn(old)).toBeNull();
  expect(await goOn(old, 8)).toBeNull(); // it still has 8
  expect(await goOn(chat)).toBeNull();
  // Any other number that somebody named has to be named again.
  expect(await goOn(other)).toMatchObject(CHANGED);
}, 120_000);

test("amc agent-loop run has 128 steps and resumes chats with 64 or 8", async () => {
  process.chdir(workspace);
  const run = async (...flags: string[]): Promise<{ readonly id: string; readonly endings: number; readonly said: string }> => {
    const out: string[] = [], said: string[] = [], program = new Command();
    program.exitOverride();
    registerAgentCommands(program, { log: line => out.push(line), error: line => said.push(line), fail: () => { said.push("(failed)"); }, exit: () => undefined });
    await program.parseAsync(["agent-loop", "run", "--credentials-home", home, "Hello", "--json", "--keep-open", ...flags], { from: "user" });
    const summary = JSON.parse(out.at(-1) ?? "{}") as Partial<AgentRunSummary>;
    return { id: summary.sessionId ?? "", endings: summary.endings?.length ?? 0, said: said.join(" ") };
  };
  const chat = await run(), prior = await run("--max-steps", "64"), old = await run("--max-steps", "8");
  expect([chat, prior, old].map(({ id }) => recordedLoopSteps(workspace, id))).toEqual([128, 64, 8]);
  expect(await run("--session", prior.id)).toMatchObject({ id: prior.id, endings: 2 });
  expect(await run("--session", old.id)).toMatchObject({ id: old.id, endings: 2 });
  expect(await run("--session", chat.id)).toMatchObject({ id: chat.id, endings: 2 });
  await expect(run("--session", chat.id, "--max-steps", "8")).rejects.toMatchObject({ code: "CONFIGURATION_MISMATCH" });
}, 120_000);
