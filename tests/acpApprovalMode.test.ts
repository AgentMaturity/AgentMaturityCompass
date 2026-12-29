import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { startAcpStdio } from "../src/acp/acpStdioMain.js";
import { listApprovalRequests } from "../src/approvals/approvalChainStore.js";
import { AMCNativeClient } from "../src/sdk/nativeAgentClient.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import { initWorkspace } from "../src/workspace.js";

let workspace: string;
beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "acp-mode-")));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});
afterEach(() => { rmSync(workspace, { recursive: true, force: true }); vi.unstubAllEnvs(); });

test("ACP rejects competing gate options before starting a session", () => {
  for (const other of [{ approveTools: "WRITE_HIGH" }, { approveRisk: "low" }]) {
    expect(() => startAcpStdio({ workspace, providerId: "stub", agentId: "default", systemPrompt: "Read.",
      tools: "workspace", approvalMode: "default", ...other })).toThrow(/--approval-mode/);
  }
});

test("the SDK sends plan to the child and it survives the session identity check", async () => {
  applyStarterProfile(workspace, "coding", { username: "owner", password: randomUUID() });
  const options = { workspace, provider: "stub", tools: "workspace", trustWorkspace: true,
    command: [process.execPath, resolve("dist/cli.js")], env: { AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE } } as const;
  const client = await AMCNativeClient.start({ ...options, approvalMode: "plan" });
  const id = await (async () => {
    try {
      const session = await client.newSession();
      const reply = await session.prompt(JSON.stringify({ tool: "fs.write", arguments: { path: "new.txt", content: "hi" } })).result;
      expect(JSON.stringify(reply.updates)).toContain("simulated, not executed");
      expect(listApprovalRequests({ workspace })).toHaveLength(0);
      expect(existsSync(join(workspace, "new.txt"))).toBe(false);
      await session.release();
      return session.sessionId;
    } finally { await client.close(); }
  })();
  const changed = await AMCNativeClient.start({ ...options, approvalMode: "default" });
  try { await expect(changed.resumeSession(id)).rejects.toThrow(); } finally { await changed.close(); }
  const same = await AMCNativeClient.start({ ...options, approvalMode: "plan" });
  try { expect((await same.resumeSession(id)).sessionId).toBe(id); } finally { await same.close(); }
}, 60000);

import { PassThrough } from "node:stream";
import { NativeTaskDescriptors, nativeTaskId, taskDescriptorSchema, type NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";

test("Studio signs refuse mode for detached workspace tasks only", () => {
  const clientRequestId = randomUUID(), principalId = "session:LOCAL_USER:owner";
  const record = { kind: "amc/studio-native-task/v1", principalId, taskId: nativeTaskId(principalId, clientRequestId),
    agentId: "default", provider: "stub", sessionId: null, model: null, demo: false, tools: "workspace", toolsDigest: "d".repeat(64),
    maxSteps: 3, maxTokens: 512, createdAt: 1, updatedAt: 1, revision: 1, pendingTurn: true, closed: false,
    submissions: [{ clientRequestId, revision: 1, bodyHash: "e".repeat(64) }], approvalMode: "refuse" };
  expect(taskDescriptorSchema.safeParse(record).success).toBe(false);
  expect(taskDescriptorSchema.parse({ ...record, detached: true })).toMatchObject({ approvalMode: "refuse" });
  expect(taskDescriptorSchema.safeParse({ ...record, detached: true, approvalMode: "default" }).success).toBe(false);
});

test("a detached ACP launch accepts refusal and rejects interactive decisions", async () => {
  applyStarterProfile(workspace, "coding", { username: "owner", password: randomUUID() });
  const id = "a".repeat(64);
  const options = { workspace, providerId: "stub", agentId: "default", systemPrompt: "Read.", tools: "workspace",
    stdin: new PassThrough(), stdout: new PassThrough(), steeringTaskId: id, detachedTask: id,
    initiator: "LOCAL_USER:owner", credentialsMode: "operator-only", maxRetries: "0" } as const;
  expect(() => startAcpStdio({ ...options, approvalMode: "default" })).toThrow(/--approval-mode/);
  const read = vi.spyOn(NativeTaskDescriptors.prototype, "read").mockReturnValue({ agentId: "default", principalId: "session:LOCAL_USER:owner", closed: false } as NativeTaskDescriptor);
  try {
    const handle = startAcpStdio({ ...options, approvalMode: "refuse" });
    await handle.close();
  } finally { read.mockRestore(); }
});

import { Command } from "commander";
import { registerAcpCommands } from "../src/acp/acpCli.js";
import * as stdio from "../src/acp/acpStdioMain.js";
import * as startup from "../src/acp/acpStartupRefusal.js";
import * as signatures from "../src/ledger/signaturesAhead.js";
import { NATIVE_TASK_COPY_ENV, NATIVE_TASK_SYSTEM_PROMPT_ENV } from "../src/acp/acpRuntimeContracts.js";

test.each(["garden", "../other"])("ACP consumes the page's copy choice before startup (%s)", async name => {
  vi.stubEnv(NATIVE_TASK_COPY_ENV, name);
  vi.stubEnv(NATIVE_TASK_SYSTEM_PROMPT_ENV, "Work in the copy.");
  const program = new Command().exitOverride();
  registerAcpCommands(program);
  const start = vi.spyOn(stdio, "startAcpStdio").mockReturnValue({ agent: {} as stdio.AcpStdioHandle["agent"], close: async () => {} });
  // The test has no protocol client to read the refusal or process to close.
  const refusal = vi.spyOn(startup, "serveAcpStartupRefusal").mockReturnValue(new Promise(() => {}));
  vi.spyOn(signatures, "beginSignatureChecks").mockResolvedValue();
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  vi.spyOn(process, "on").mockReturnValue(process);
  const errors = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    await program.parseAsync(["acp", "--tools", "workspace", "--workspace-tool", "fs.read", "--workspace-tool", "ls",
      "--approval-mode", "default", "--stop", "max-turns:2"], { from: "user" });
    expect(process.env[NATIVE_TASK_COPY_ENV]).toBeUndefined();
    expect(process.env[NATIVE_TASK_SYSTEM_PROMPT_ENV]).toBeUndefined();
    if (name === "garden") {
      expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspace, folderCopy: name, tools: "workspace",
        approvalMode: "default", toolNames: ["fs.read", "ls"], stop: ["max-turns:2"], systemPrompt: "Work in the copy." }));
      expect(refusal).not.toHaveBeenCalled();
    } else {
      expect(start).not.toHaveBeenCalled();
      expect(refusal).toHaveBeenCalledOnce();
      expect(errors).toHaveBeenCalledWith(expect.stringContaining("does not know this copy"));
    }
  } finally { vi.restoreAllMocks(); }
});

test.each(["SIGINT", "SIGTERM"] as const)("ACP closes its program on %s and reports any unsealed session", async signal => {
  const program = new Command().exitOverride();
  registerAcpCommands(program);
  const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  if (signal === "SIGTERM") close.mockRejectedValueOnce(new Error("Cannot seal"));
  const start = vi.spyOn(stdio, "startAcpStdio").mockReturnValue({ agent: {} as stdio.AcpStdioHandle["agent"], close });
  vi.spyOn(signatures, "beginSignatureChecks").mockResolvedValue();
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  const signals = vi.spyOn(process, "on").mockReturnValue(process);
  const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
  const errors = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    await program.parseAsync(["acp", "--provider", "stub", "--model", "test", "--max-retries", "0", "--tools", "workspace",
      "--keep-chats", "--trust-workspace", "--credentials-home", workspace, "--credentials-mode", "operator-only",
      "--validate", "unit", "--validate", "types", "--mcp", "project:notes", "--mcp", "user:calendar"], { from: "user" });
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ validate: ["unit", "types"], mcp: ["project:notes", "user:calendar"],
      keepChats: true, credentialsHome: workspace, credentialsMode: "operator-only", maxRetries: "0" }));
    expect(exit).not.toHaveBeenCalled();
    const stop = signals.mock.calls.find(([event]) => event === signal)?.[1] as (() => void) | undefined;
    stop!();
    await Promise.resolve();
    expect(close).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledExactlyOnceWith(signal === "SIGINT" ? 0 : 1);
    if (signal === "SIGTERM") expect(errors).toHaveBeenCalledWith(expect.stringContaining("could not seal every owned session"));
  } finally { vi.restoreAllMocks(); }
});

test("amc acp sends the selected memory size to Ollama even when the chat stays whole", async () => {
  const program = new Command().exitOverride();
  registerAcpCommands(program);
  const { paramsFor } = await import("../src/cli-agent-options.js");
  const start = vi.spyOn(stdio, "startAcpStdio").mockReturnValue({ agent: {} as stdio.AcpStdioHandle["agent"], close: async () => {} });
  vi.spyOn(signatures, "beginSignatureChecks").mockResolvedValue();
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  vi.spyOn(process, "on").mockReturnValue(process);
  try {
    await program.parseAsync(["acp", "--provider", "ollama", "--model", "local", "--no-auto-compact", "--context-window", "32000"], { from: "user" });
    expect(start).toHaveBeenCalledOnce();
    const [init] = start.mock.calls[0]!;
    expect(init.compaction).toEqual({ contextWindowTokens: null });
    expect(paramsFor(init.providerId, 512, init)).toMatchObject({ options: { num_ctx: 32000 } });
  } finally { vi.restoreAllMocks(); }
});
