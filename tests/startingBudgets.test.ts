/**
 * The numbers a new folder starts with (src/budgets/startingBudgets.ts), and how a folder with AMC's first, small numbers
 * gets them (src/budgets/largerNumbers.ts): offered to an owner in House rules, and only while nobody chose the small ones.
 */
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { handleConsoleReadRoute } from "../src/api/consoleReadRouter.js";
import { acceptUnknownUsageAsync, budgetsPath, defaultBudgets, loadBudgetsConfig, signBudgetsConfig, verifyBudgetsConfigSignature, type BudgetsConfig } from "../src/budgets/budgets.js";
import type { largerNumbers } from "../src/budgets/largerNumbers.js";
import { startingBudgets } from "../src/budgets/startingBudgets.js";
import { withLarger } from "../src/console/assets/houseRules/larger.js";
import { ensureSigningKeys } from "../src/crypto/keys.js";
import { keysetDeclared } from "../src/keys/keyset.js";
import { applyPolicyPack } from "../src/policyPacks/packApply.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { initWorkspaceAsync } from "../src/workspaceInitializationAsync.js";
import { agentCall, OWNER_ONE, OWNER_TWO, sentMessages, switchOn } from "./helpers/agentCall.js";

const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function folder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-numbers-")));
  dirs.push(dir);
  return dir;
}
const older = (): string => { const dir = folder(); initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" }); return dir; };
const save = (dir: string, config: BudgetsConfig): void => { writeFileSync(budgetsPath(dir), YAML.stringify(config)); signBudgetsConfig(dir); };
async function limits(dir: string): Promise<{ largerNumbers: ReturnType<typeof largerNumbers>; digest: string }> {
  const route = "/api/v1/console/house-rules";
  let text = "";
  const res = { setHeader() {}, writeHead() {}, end(value: string) { text = value; } } as unknown as ServerResponse;
  await handleConsoleReadRoute(route, "GET", { url: route } as IncomingMessage, res, dir);
  return (JSON.parse(text) as { data: { limits: { largerNumbers: ReturnType<typeof largerNumbers>; digest: string } } }).data.limits;
}

describe("a new folder lets a long task through", () => {
  it.each([["a plain one", false], ["one whose keys are declared already", true]] as const)("%s has the larger numbers, signed", async (_name, keys) => {
    const dir = folder();
    if (keys) ensureSigningKeys(dir);
    expect(keysetDeclared(dir)).toBe(keys);
    await initWorkspaceAsync({ workspacePath: dir });
    expect(loadBudgetsConfig(dir)).toEqual(startingBudgets());
    expect(verifyBudgetsConfigSignature(dir).valid).toBe(true);
    const { daily, perMinute } = startingBudgets().budgets.perAgent.default!;
    expect([daily.maxLlmRequests, daily.maxLlmTokens, perMinute.maxLlmRequests, perMinute.maxLlmTokens]).toEqual([5_000, 100_000_000, 120, 10_000_000]);
    expect(daily.maxToolExecutes).toEqual({ READ_ONLY: 500, WRITE_LOW: 1_000, WRITE_HIGH: 300, NETWORK_EXTERNAL: 200, DEPLOY: 3, SECURITY: 0, FINANCIAL: 0, DATA_EXPORT: 2, IDENTITY: 2 });
  }, 120_000);

  it("a folder made without the starting rules keeps the careful numbers", () => {
    expect(loadBudgetsConfig(older())).toEqual(defaultBudgets());
  }, 60_000);

  it("the sixth command of a day runs, and the first past the limit does not", async () => {
    const dir = folder();
    await initWorkspaceAsync({ workspacePath: dir });
    switchOn(dir, ["test.send"]);
    const send = (text: string) => agentCall({ workspace: dir, tool: "test.send", args: { text }, voters: [OWNER_ONE, OWNER_TWO] });
    for (const text of ["1", "2", "3", "4", "5", "6"]) expect(await send(text), text).toMatchObject({ outcome: "OK" });
    const config = loadBudgetsConfig(dir);
    config.budgets.perAgent.default!.daily.maxToolExecutes.WRITE_HIGH = 6;
    save(dir, config);
    expect((await send("7")).content).toContain("WRITE_HIGH");
    expect(sentMessages(dir)).toEqual(["1", "2", "3", "4", "5", "6"]);
  }, 180_000);
});

describe("a folder with AMC's first, small numbers", () => {
  it("offers the larger ones, and an owner's press signs them once", async () => {
    const dir = older(), token = "numbers-token";
    await acceptUnknownUsageAsync(dir, "default"); // an answer of the owner, not a number
    const accepted = loadBudgetsConfig(dir).budgets.perAgent.default!.acceptUnknownUsageBefore;
    const { largerNumbers: offered, digest: expectedDigest } = await limits(dir);
    expect(offered?.daily.maxLlmTokens).toBe(100_000_000);
    const api = await startStudioApiServer({ workspace: dir, host: "127.0.0.1", port: 0, token });
    try {
      const press = (sent = token) => fetch(`${api.url}/budgets/apply`, { method: "POST", headers: { "x-amc-admin-token": sent, "content-type": "application/json" },
        body: JSON.stringify({ config: withLarger(loadBudgetsConfig(dir), offered!), expectedDigest }) });
      expect((await press("somebody else")).status).toBeGreaterThanOrEqual(401);
      expect((await limits(dir)).digest).toBe(expectedDigest);
      expect((await press()).status).toBe(200);
      expect((await press()).status, "the file changed since it was read").toBe(409);
    } finally { await api.close(); }
    expect(loadBudgetsConfig(dir).budgets.perAgent.default).toEqual({ ...startingBudgets().budgets.perAgent.default, acceptUnknownUsageBefore: accepted });
    expect((await limits(dir)).largerNumbers).toBeNull();
  }, 120_000);

  it("offers nothing once somebody chose: a changed number, a rule pack, a file AMC cannot check", async () => {
    const changed = older(), packed = older(), unsigned = older();
    const config = loadBudgetsConfig(changed);
    config.budgets.perAgent.default!.daily.maxToolExecutes.DEPLOY = 2;
    save(changed, config);
    applyPolicyPack({ workspace: packed, packId: "code-agent.low", agentId: "default" });
    expect(loadBudgetsConfig(packed), "the pack has the same numbers").toEqual(defaultBudgets());
    appendFileSync(budgetsPath(unsigned), "# edited\n");
    for (const dir of [changed, packed, unsigned]) expect((await limits(dir)).largerNumbers).toBeNull();
  }, 120_000);
});

it("the fingerprint of the careful numbers did not move, because packs and plans are built on them", () => {
  expect(sha256Hex(YAML.stringify(defaultBudgets()))).toBe(sha256Hex(readFileSync(budgetsPath(older()))));
});
