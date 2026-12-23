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
