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

function project(more: object = {}): string {
  const { tools } = startingToolsConfig();
  return folder(toolsConfigSchema.parse({ tools: { ...tools, ...more, version: 4, allowedTools: [...tools.allowedTools, { ...fencedCommandTool(), questions: { always: ["npm test"] } }] } }));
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

import { rules } from "../src/setup/chat-commands/rules.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";

async function chatRule(workspace: string, words: string, answer = "no"): Promise<string> {
  const lines: string[] = [];
  const say = (line: string): void => { lines.push(line); };
  await rules.run(words, {
    workspace, agentId: "default", switches: () => [], own: { openVault: () => {} }, say, log: say,
    question: async (prompt: string) => { say(prompt); return answer; }
  } as unknown as ChatCommandView);
  return lines.join("\n");
}

test("/rules value shows the name and keeps its value out of the chat and signed rules", async () => {
  const dir = project(), value = "local-report-fixture";
  vi.stubEnv("REPORT_URL", value);
  const result = await chatRule(dir, 'value "REPORT_URL"', "yes");
  expect(result).toContain("REPORT_URL may hold a key or a password.");
  expect(result).toContain("AMC signed the change.");
  const shown = await chatRule(dir, "");
  expect(shown).toContain("Commands get: REPORT_URL");
  expect(listText(dir)).toContain("REPORT_URL");
  expect(result + shown + listText(dir)).not.toContain(value);
});

test("/rules remove stops passing a named value to commands", async () => {
  const dir = project();
  expect(await chatRule(dir, "value REPORT_FORMAT", "y")).toContain("AMC signed the change.");
  expect(await chatRule(dir, "")).toContain("REPORT_FORMAT (no value here)");
  expect(await chatRule(dir, "remove REPORT_FORMAT", "yes")).toContain("Commands no longer get REPORT_FORMAT.");
  expect(listText(dir)).not.toContain("REPORT_FORMAT");
});

test("a check after changes stands among the rules, and remove takes it away", async () => {
  const check = (id: string, command: string) => ({ id, title: command, command, timeoutMs: 120_000, layer: "runtime" as const });
  const dir = project({ afterEdits: { checks: [check("lint", "npm run lint"), check("test", "npm test")] } });
  expect(await chatRule(dir, "")).toContain("Checks after a change: npm run lint, npm test");
  expect(await chatRule(dir, "remove npm run lint", "")).toContain("Nothing changed.");
  expect(await chatRule(dir, "remove npm run lint", "y")).toContain("AMC no longer runs this check: npm run lint.");
  expect(await chatRule(dir, "")).toContain("Checks after a change: npm test");
  // A rule and a check hold the same words: the rule goes first, and the check stays until the person asks again.
  expect(await chatRule(dir, "remove npm test", "y")).not.toContain("no longer runs this check");
  expect(await chatRule(dir, "remove npm test", "y")).toContain("AMC no longer runs this check: npm test.");
  expect(listText(dir)).not.toContain("afterEdits");
  await expect(chatRule(dir, "remove npm test", "y")).rejects.toThrow("No rule and no check holds exactly this command.");
});

test("declining /rules reach keeps the signed sites unchanged", async () => {
  const dir = project(), before = listText(dir);
  const reply = await chatRule(dir, "reach docs.example.org");
  expect(reply).toContain("docs.example.org");
  expect(reply).toContain("Nothing changed.");
  expect(listText(dir)).toBe(before);
});

test("/rules value refuses an assignment without printing its contents", async () => {
  const dir = project(), before = listText(dir);
  await expect(chatRule(dir, "value REPORT_URL=private")).rejects.toThrow("Write the name alone, such as DATABASE_URL. AMC takes the value from where it runs.");
  expect(listText(dir)).toBe(before);
});
