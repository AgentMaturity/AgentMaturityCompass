import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as residency from "../src/residency/checkEgress.js";
import { initUsersConfig } from "../src/auth/authApi.js";
import { fence } from "./helpers/mockFence.js";
import { folder, listText, PASSWORD, press, removeFolders, sign } from "./helpers/aiRules.js";

beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "chat-rule-test");
  Object.assign(fence, { there: true, commands: [], end: {} });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); removeFolders(); });

test("switching commands on needs the owner's password even with two approvers", async () => {
  const dir = folder(), change = { commands: true, ownYes: false };
  initUsersConfig({ workspace: dir, username: "robin", password: PASSWORD });
  const before = listText(dir), { data } = await press(dir, change);
  const approval = { approve: data!.digest, confirmed: data!.weaker };
  expect(await press(dir, change, approval)).toMatchObject({ status: 403, code: "PASSWORD_WRONG" });
  expect(listText(dir)).toBe(before);
  expect(data!.password).toBe(true);
  expect(await press(dir, change, { ...approval, password: PASSWORD })).toMatchObject({ status: 201, data: { signed: true } });
}, 60_000);

test("an own yes for an open site still refers to the reviewed list", async () => {
  const dir = folder(), change = { pages: "docs.example.org", ownYesWeb: true };
  initUsersConfig({ workspace: dir, username: "robin", password: PASSWORD });
  await sign(dir, { ...change, ownYesWeb: false });
  const seen = await press(dir, change);
  expect(seen.data).toMatchObject({ signed: false, password: true });
  await sign(dir, { site: { name: "news.example.org", on: true, for: "pages" } });
  const reply = await press(dir, change, { approve: seen.data!.digest, confirmed: seen.data!.weaker, password: PASSWORD });
  expect(reply).toMatchObject({ status: 409, code: "RULES_CHANGED" });
}, 60_000);

test("opening real pages rechecks residency for an already listed site", async () => {
  const dir = folder(), name = "docs.example.org";
  await sign(dir, { site: { name, on: true, for: "pages" } });
  vi.spyOn(residency, "networkToolRefused").mockReturnValue(true);
  expect(await press(dir, { pages: name, ownYesWeb: false })).toMatchObject({ status: 409, code: "NOT_POSSIBLE" });
}, 60_000);
