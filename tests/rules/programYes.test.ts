import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { addUser, initUsersConfig } from "../../src/auth/authApi.js";
import { rulesNow } from "../../src/rules/commandsOn.js";
import { programToSign, programYesCounts, programYesOn, programYesViews } from "../../src/rules/programYes.js";
import { startingToolsConfig } from "../../src/setup/startingRules.js";
import { toolsConfigSchema } from "../../src/toolhub/toolsSchema.js";
import { folder, PASSWORD, removeFolders, sign } from "../helpers/aiRules.js";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
afterEach(() => { removeFolders(); vi.unstubAllEnvs(); });

const name = "mcp_notes_0123456789abcdef";
const tool = (configSha256: string) => ({ name, actionClass: "WRITE_HIGH" as const,
    context: { kind: "mcp" as const, server: { name: "Notes", id: "notes", configSha256 } } });
const reviewed = tool("a".repeat(64));
function prepared(): string {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "program-yes-fixture");
  const { tools } = startingToolsConfig();
  const workspace = folder(toolsConfigSchema.parse({ tools: { ...tools, allowedTools: [...tools.allowedTools, reviewed] } }));
  initUsersConfig({ workspace, username: "ana", password: PASSWORD });
  return workspace;
}

it("counts a lone owner's yes only for the reviewed program while the folder qualifies", async () => {
  const workspace = prepared();
  const counts = () => programYesCounts(workspace, name);
  expect(counts()).toBe(false);
  await sign(workspace, { program: "notes", ownYes: "on" });
  expect(counts()).toBe(true);
  expect(programToSign(workspace, name)).toBeNull();
  const rules = rulesNow(workspace);
  expect(programYesViews(rules, rules.tools!)).toEqual([{ id: "notes", on: true, refusal: null }]);
  expect(programYesOn(rules, tool("b".repeat(64)))).toBe(false);
  expect(programYesOn(rules, { ...reviewed, requireExecTicket: true })).toBe(false);
  expect(programYesOn({ ...rules, organisation: { state: "refused", reason: "not available" } }, reviewed)).toBe(false);
  mkdirSync(join(workspace, "amc-control-plans", "regulated-starter"), { recursive: true });
  expect(counts()).toBe(false);
});

it("asks two people again when another account joins", async () => {
  const workspace = prepared();
  await sign(workspace, { program: "notes", ownYes: "on" });
  expect(programYesCounts(workspace, name)).toBe(true);
  addUser({ workspace, username: "sam", roles: ["VIEWER"], password: PASSWORD });
  expect(programYesCounts(workspace, name)).toBe(false);
});
