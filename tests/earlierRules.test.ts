import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { initUsersConfig } from "../src/auth/authApi.js";
import { earlierRules } from "../src/rules/earlierRules.js";
import { listRows } from "../src/rules/listRows.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import type { ToolDefinition, ToolsConfig } from "../src/toolhub/toolsSchema.js";
import { sha256Hex } from "../src/utils/hash.js";
import { everything, folder, listText, press, refused, removeFolders, route, sign } from "./helpers/aiRules.js";

beforeAll(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "earlier-rules"); });
afterAll(() => { vi.unstubAllEnvs(); removeFolders(); });

const off = (name: string) => ({ names: [name], on: false });
const withTool = (tool: ToolDefinition): ToolsConfig => {
  const list = startingToolsConfig();
  return { tools: { ...list.tools, allowedTools: [...list.tools.allowedTools, tool] } };
};

test("an owner sees every change and puts an earlier list back, byte for byte", async () => {
  const dir = folder(), start = listText(dir);
  expect(earlierRules(dir)).toEqual([]);
  await sign(dir, off("ls"));
  const first = listText(dir);
  await sign(dir, off("glob"));
  await sign(dir, off("fs.read"));
  const lists = earlierRules(dir);
  expect(lists.map(({ digest, why }) => [digest, why])).toEqual([[sha256Hex(Buffer.from(listText(dir))), "This list counts now."], [lists[1]!.digest, null], [sha256Hex(Buffer.from(first)), null], [sha256Hex(Buffer.from(start)), null]]);
  expect([lists[0]!.words[0], lists[2]!.at! > 0, lists[3]!.at]).toEqual(["Switched off: Read files. No agent can use it here.", true, null]);

  // Going back is less strict here, so AMC asks for each point again.
  const back = { back: lists[2]!.digest }, seen = await press(dir, back), before = everything(dir);
  expect(seen.data!.weaker).toEqual(["Agents may use one more tool: Read files.", "Agents may use one more tool: Find files by name."]);
  expect((await press(dir, back, { approve: seen.data!.digest })).code).toBe("CONFIRM_WEAKER");
  expect(everything(dir)).toEqual(before);
  await sign(dir, back);
  expect(listText(dir)).toBe(first);
  expect(listRows(dir)[0]).toMatchObject({ digest: back.back });
}, 120_000);

test("a copy that is gone or changed cannot come back, and neither can a list that no signed row names", async () => {
  const dir = folder();
  await sign(dir, off("ls"));
  await sign(dir, off("glob"));
  const [, second, start] = earlierRules(dir), copy = (digest: string) => join(dir, ".amc/rule-copies", `${digest}.yaml`), gone = [409, "NOT_POSSIBLE", "AMC does not have this list any more."];
  writeFileSync(copy(second!.digest), "tools: {}\n");
  rmSync(copy(start!.digest));
  expect(earlierRules(dir).slice(1).map(({ why }) => why)).toEqual([gone[2], gone[2]]);
  const loose = Buffer.from(listText(dir).replace("denyByDefault: true", "denyByDefault: false"));
  writeFileSync(copy(sha256Hex(loose)), loose);
  for (const digest of [second!.digest, start!.digest, sha256Hex(loose)]) expect(refused(await press(dir, { back: digest }))).toEqual(gone);
}, 120_000);

test("a list with a tool that AMC does not have now stays where it is, and says which", async () => {
  const old = folder(withTool({ name: "old.tool", actionClass: "READ_ONLY" } as ToolDefinition));
  await sign(old, off("old.tool"));
  const said = "This list names a tool that AMC does not have now: old.tool.";
  expect(earlierRules(old).at(-1)!.why).toBe(said);
  expect(refused(await press(old, { back: earlierRules(old).at(-1)!.digest }))).toEqual([409, "NOT_POSSIBLE", said]);
}, 120_000);

test("the name of the owner stands with the change", async () => {
  const dir = folder(), { owner } = initUsersConfig({ workspace: dir, username: "ana", password: "earlier-rules-password" });
  const change = off("ls");
  const seen = await route<{ digest: string; weaker: string[] }>(dir, "POST", { change }, owner.userId);
  expect((await route(dir, "POST", { change, approve: seen.data!.digest, confirmed: seen.data!.weaker }, owner.userId)).status).toBe(201);
  expect(earlierRules(dir).map(({ who }) => who)).toEqual(["ana", null]);
}, 120_000);
