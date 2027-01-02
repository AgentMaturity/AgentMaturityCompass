import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { initToolsConfig, pathAllowedByPatterns } from "../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { permitAgentActions } from "./helpers/actionPolicyFixtures.js";
import { storeIdFixture } from "./helpers/storeIdFixture.js";

// A deny list holds for a name at the top of the workspace as it does for one in a folder.
const fixture = storeIdFixture(), folders: string[] = [];
afterEach(async () => {
  while (folders.length > 0) rmSync(folders.pop()!, { recursive: true, force: true });
  await fixture.cleanUp();
});
const ALLOW = ["**"], DENY = ["**/.git/**", "**/.env", "secret/**"];
const FILES = [".git/config", ".env", "sub/.env", "secret/key.txt", ".github/x", "src/a.ts"];
const OPEN = [".github/x", "src/a.ts"];

test("the deny list is asked for the name with and without ./ in front", () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-deny-top-"));
  folders.push(workspace);
  expect(FILES.filter((name) => pathAllowedByPatterns(workspace, join(workspace, name), ALLOW, DENY).ok)).toEqual(OPEN);
  // The allow list is read as it was: what a list of today does not name stays closed.
  expect(FILES.filter((name) => pathAllowedByPatterns(workspace, join(workspace, name), ["./**"]).ok)).toEqual(["sub/.env", "secret/key.txt", "src/a.ts"]);
});

test("a program that asks at /toolhub reads what the signed lists leave open, and nothing else", async () => {
  const f = await fixture.studio(), agentId = "default";
  initApprovalPolicy(f.workspace);
  initBudgets(f.workspace, agentId);
  permitAgentActions(f.workspace, agentId);
  writeRuntimeFirewallPolicy({ workspace: f.workspace, mode: "observe" });
  const config = defaultToolsConfig();
  initToolsConfig(f.workspace, { tools: { ...config.tools, allowedTools: config.tools.allowedTools.map((tool) =>
    tool.name === "fs.read" ? { ...tool, allow: { paths: ALLOW }, deny: { paths: DENY } } : tool) } });
  for (const name of FILES) {
    mkdirSync(dirname(join(f.workspace, name)), { recursive: true });
    writeFileSync(join(f.workspace, name), `inside ${name}\n`);
  }
  const { token } = issueLeaseForCli({ workspace: f.workspace, agentId, ttl: "60m", scopes: "toolhub:intent,toolhub:execute", routes: "/openai",
    models: "*", rpm: 500, tpm: 1_000_000, maxCostUsdPerDay: null });
  const post = async (path: string, body: unknown): Promise<string> => (await fetch(`${f.url}${path}`, { method: "POST",
    headers: { "content-type": "application/json", "x-amc-lease": token }, body: JSON.stringify(body) })).text();
  const read: string[] = [];
  for (const name of FILES) {
    const intent = JSON.parse(await post("/toolhub/intent", { agentId, toolName: "fs.read", requestedMode: "EXECUTE", args: { path: name } })) as { intentId?: string };
    if (intent.intentId && (await post("/toolhub/execute", { intentId: intent.intentId })).includes(`inside ${name}`)) read.push(name);
  }
  expect(read).toEqual(OPEN);
}, 120_000);
