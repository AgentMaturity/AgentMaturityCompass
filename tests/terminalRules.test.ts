import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import { canOpenSites } from "../src/rules/alwaysHere.js";
import { changeFor, signChange } from "../src/rules/rulesCli.js";
import { fencedCommandTool, startingToolsConfig } from "../src/setup/startingRules.js";
import { toolsConfigSchema } from "../src/toolhub/toolsSchema.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { folder, listText, PASSWORD, removeFolders } from "./helpers/aiRules.js";
import { installLayer, removeLayer } from "./helpers/managedLayer.js";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
beforeEach(() => {
  clearAgentMarkersForTest();
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "terminal-rules-test");
});
afterEach(() => {
  if (tty) Object.defineProperty(process.stdin, "isTTY", tty);
  else Reflect.deleteProperty(process.stdin, "isTTY");
  vi.unstubAllEnvs();
  removeFolders();
  removeLayer();
});

function project(): string {
  const { tools } = startingToolsConfig();
  return folder(toolsConfigSchema.parse({ tools: { ...tools, version: 4, allowedTools: [...tools.allowedTools, { ...fencedCommandTool(), questions: { always: ["npm test"] } }] } }));
}
const removeQuestion = (dir: string, ask: () => Promise<boolean>) =>
  signChange(dir, changeFor(dir, { remove: "npm test" }), () => {}, ask);

test.each(["regulated", "shared", "managed"])("terminal keeps required questions in a %s workspace", async kind => {
  const dir = project();
  expect(canOpenSites(dir)).toBe(true);
  if (kind === "regulated") mkdirSync(join(dir, "amc-control-plans", "regulated-starter"), { recursive: true });
  if (kind === "shared") {
    initUsersConfig({ workspace: dir, username: "ana", password: PASSWORD });
    addUser({ workspace: dir, username: "ben", password: "another long password", roles: ["OWNER"] });
  }
  if (kind === "managed") installLayer({ approvals: { requiredClasses: ["WRITE_HIGH"] } });
  expect(canOpenSites(dir)).toBe(false); // no offer that ends in a refusal
  const before = listText(dir);
  await expect(removeQuestion(dir, async () => true)).rejects.toThrow("An owner does that on the page What an AI may do.");
  expect(listText(dir)).toBe(before);
});

test("the terminal checks the workspace again when the person answers", async () => {
  const dir = project(), before = listText(dir);
  await expect(removeQuestion(dir, async () => false)).resolves.toBeNull();
  await expect(removeQuestion(dir, async () => {
    mkdirSync(join(dir, "amc-control-plans", "regulated-starter"), { recursive: true });
    return true;
  })).rejects.toThrow("terminal");
  expect(listText(dir)).toBe(before);
  await expect(signChange(dir, changeFor(dir, { list: "always", text: "npm run lint" }), () => {}, async () => true)).resolves.toMatchObject({ signed: true });
});
