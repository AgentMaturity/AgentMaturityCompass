import { appendFileSync, mkdtempSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import { handleConsoleReadRoute } from "../src/api/consoleReadRouter.js";
import { initWorkspace } from "../src/workspace.js";
import { applyPolicyPack } from "../src/policyPacks/packApply.js";
import { budgetsPath, signBudgetsConfig } from "../src/budgets/budgets.js";

const route = "/api/v1/console/house-rules";
async function read(workspace: string): Promise<unknown> {
  let text = "";
  const res = { setHeader() {}, writeHead() {}, end(value: string) { text = value; } } as unknown as ServerResponse;
  expect(await handleConsoleReadRoute(route, "GET", { url: route } as IncomingMessage, res, workspace)).toBe(true);
  expect(text).not.toContain(workspace);
  return (JSON.parse(text) as { data: unknown }).data;
}

afterEach(() => vi.unstubAllEnvs());

test("all five roles can read verified numbers and see differences since the last rule set", async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  const workspace = mkdtempSync(join(tmpdir(), "house-"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  expect(resolveApiRolePolicy(route, "GET").roles).toEqual(expect.arrayContaining(["OWNER","OPERATOR","AUDITOR","VIEWER","APPROVER"]));
  expect(await read(workspace)).toMatchObject({ places: { limited: false, hosts: [] }, ruleSet: null });
  applyPolicyPack({ workspace, packId: "code-agent.low", agentId: "default" });
  expect(await read(workspace)).toMatchObject({
    limits: { state: "signed", digest: expect.stringMatching(/^[a-f0-9]{64}$/), everyAgent: { questionsPerDay: expect.any(Number) } },
    approvals: { state: "signed", kinds: { WRITE_HIGH: { votes: expect.any(Number), minutes: expect.any(Number) } } },
    tools: { state: "signed" }, ruleSet: { id: "code-agent.low", changedSince: [] }
  });
  appendFileSync(budgetsPath(workspace), "\n");
  expect(await read(workspace)).toMatchObject({ limits: { state: "not signed", everyAgent: null, digest: null } });
  signBudgetsConfig(workspace);
  expect(await read(workspace)).toMatchObject({ limits: { state: "signed" }, ruleSet: { changedSince: ["budgets.yaml"] } });
});
