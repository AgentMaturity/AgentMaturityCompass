/** Signing in and out on the page, with a practice service on this computer that wants a sign-in, as Notion or Linear do. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeMcpSignIns } from "../src/setup/nativeMcpConfig.js";
import { lockVault, unlockVault } from "../src/vault/vault.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { mcpPage, PAGE_PASSWORD } from "./helpers/mcpPage.js";
import { ACCESS, practiceService, REFRESH } from "./helpers/practiceService.js";

let f: ReturnType<typeof mcpFolders>, service: Awaited<ReturnType<typeof practiceService>>;
beforeEach(async () => { f = mcpFolders(); service = await practiceService(); });
afterEach(async () => { vi.useRealTimers(); f.end(); await service.close(); });

/** The person opens the link. What the window says at the end comes back. */
const browser = async (address: string) => (await fetch(address)).text();
type Page = ReturnType<typeof mcpPage>;
/** The page asks how far it is until something else than the same address comes. */
async function news(page: Page, word: string, before = "") {
  for (let i = 0; i < 200; i++) {
    const { data } = await page.post("waiting", { word });
    if (data?.state !== "open" || data.address !== before) return data;
    await new Promise(done => { setTimeout(done, 50); });
  }
  throw new Error("nothing happened");
}
/** From the form to the first question of the service. */
async function wanted(page: Page, name = "pages") {
  const { word } = (await page.post("plan", { name, scope: "user", url: service.address, keys: [] })).data;
  expect((await page.post("sign-in", { word })).error).toBe("Look at its tools first. The sign-in comes on the way.");
  const look = (await page.post("look", { word, password: PAGE_PASSWORD })).data;
  expect(look).toEqual({ state: "sign-in", word: expect.any(String) });
  return look.word as string;
}
/** The service asked for a name, and the page showed who gets it. Only after that does a tick count. */
async function named(page: Page, name?: string) {
  const { state, host, word } = (await page.post("sign-in", { word: await wanted(page, name) })).data;
  expect([state, host]).toEqual(["name", new URL(service.address).host]);
  return word as string;
}

it("in, the tools, the yes, out and in again, without a token in any answer or record", async () => {
  const folder = f.folder("a"), page = mcpPage(folder), first = await wanted(page), host = new URL(service.address).host;
  // The service hears nothing about AMC before the tick.
  const asked = (await page.post("sign-in", { word: first })).data;
  expect(asked).toEqual({ state: "name", host, word: expect.any(String) });
  expect(service.seen).not.toContain("POST /register");
  // A locked vault stops it before anything is used up, so the same page goes on afterwards.
  lockVault(folder); vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  expect((await page.post("sign-in", { word: asked.word, tell: true })).code).toBe("VAULT_LOCKED");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "mcp-folders-fixture"); unlockVault(folder, "mcp-folders-fixture");
  const open = (await page.post("sign-in", { word: asked.word, tell: true })).data;
  expect(open).toMatchObject({ state: "open", host, rights: ["read_pages"], more: false });
  expect((await page.post("waiting", { word: open.word })).data).toMatchObject({ state: "open", address: open.address });
  expect(await browser(open.address)).toBe("Signed in. You can close this window and go back to AMC.");
  const tools = await news(page, open.word, open.address);
  expect(tools).toMatchObject({ state: "tools", name: "user:pages", tools: [{ name: "find_page" }] });
  expect((await page.post("waiting", { word: open.word })).code).toBe("MCP_SIGN_IN_ENDED");
  expect((await page.post("allow", { word: tools.word, seen: tools.seen, tools: [{ name: "find_page", kind: "WRITE_LOW" }] })).data).toMatchObject({ tools: 1, on: true });
  expect(JSON.parse(readFileSync(join(f.home, "mcp", "pages.json"), "utf8")).server.auth).toEqual({ kind: "oauth2", allowDynamicRegistration: true });

  const [{ sha256, signedIn }] = await page.list();
  expect(signedIn).toBe(true);
  expect((await page.post("user%3Apages/try", { sha256 })).data).toMatchObject({ state: "works", tools: 1 });
  const calls = service.seen.length;
  expect((await page.post("user%3Apages/sign-out", { sha256 })).data).toEqual({ state: "signed-out", others: [], recorded: true });
  expect(service.seen).toHaveLength(calls);
  expect(await nativeMcpSignIns({ workspace: folder }).resourcesFor(new URL(service.address))).toEqual([]);
  expect((await page.post("user%3Apages/sign-out", { sha256 })).data).toEqual({ state: "not-signed-in", others: [] });
  expect((await page.list())[0].signedIn).toBe(false);

  // A program that this folder allows needs no second look, and the service got the name before.
  const { word } = (await page.post("plan", { saved: "user:pages", sha256 })).data, again = (await page.post("sign-in", { word })).data;
  await browser(again.address);
  expect(await news(page, again.word, again.address)).toEqual({ state: "signed-in", changed: false });

  const { rows, text } = f.rows(folder);
  expect(rows.filter(({ status }) => String(status).startsWith("signed-")).map(({ status, reason }) => [status, reason])).toEqual(["in", "out", "in"].map(way => [`signed-${way}`, `${host}, rights: read_pages write_pages`]));
  for (const secret of [ACCESS, REFRESH, "synthetic-code", PAGE_PASSWORD]) for (const place of [text, page.said.join("")]) expect(place).not.toContain(secret);
  expect(text).not.toContain("code_challenge");
}, 120_000);

it("a second press, a second window, a wrong answer, a no, a stop and somebody else", async () => {
  const folder = f.folder("a"), page = mcpPage(folder);
  let word = await named(page);
  const twice = await Promise.all([page.post("sign-in", { word, tell: true }), page.post("sign-in", { word, tell: true })]);
  expect(twice.map(({ status }) => status).sort()).toEqual([200, 409]);
  const open = twice.find(({ status }) => status === 200)!.data;
  expect((await mcpPage(folder, { from: "10.0.0.9" }).post("sign-in", { word: open.word })).error).toBe("Sign in on the computer where AMC runs. The way back leads there.");
  // The same program once more ends the first wait.
  const second = await named(page), newer = (await page.post("sign-in", { word: second, tell: true })).data;
  expect((await page.post("waiting", { word: open.word })).error).toBe("This sign-in has ended. Press Sign in to start again.");

  service.answersWith({ state: "made-up" });
  expect(await browser(newer.address)).toBe("That did not work. Close this window. AMC says why.");
  const wrong = await news(page, newer.word, newer.address);
  expect(wrong).toEqual({ state: "failed", word: expect.any(String), why: "The answer did not belong to the sign-in that you started, so AMC threw it away. Press Sign in to start again." });
  service.answersWith({ error: "access_denied" });
  const denied = (await page.post("sign-in", { word: wrong.word, tell: true })).data;
  await browser(denied.address);
  const no = await news(page, denied.word, denied.address);
  expect(no.why).toBe("The service did not let AMC in, or you said no there. Nothing changed. Press Sign in to start again.");
  ({ word } = (await page.post("sign-in", { word: no.word, tell: true })).data);
  expect((await page.post("waiting", { word, stop: true })).data).toEqual({ state: "start", word: expect.any(String) });
  expect((await page.post("waiting", { word })).code).toBe("MCP_SIGN_IN_ENDED");
  expect(service.seen).not.toContain("POST /token");
  expect(await page.list()).toEqual([]);
}, 120_000);

it("a service that wants more rights later says which, and one that knows only its own programs is refused in words", async () => {
  const folder = f.folder("a"), page = mcpPage(folder);
  service.wantsMore();
  const open = (await page.post("sign-in", { word: await named(page), tell: true })).data;
  await browser(open.address);
  const more = await news(page, open.word, open.address);
  expect(more).toMatchObject({ state: "open", more: true, rights: ["read_pages", "write_pages", "delete_pages"] });
  await browser(more.address);
  expect(await news(page, open.word, more.address)).toMatchObject({ state: "tools" });

  await nativeMcpSignIns({ workspace: folder }).remove(new URL(service.address));
  service.knowsOnlyItsOwn();
  expect((await page.post("sign-in", { word: await wanted(page, "other"), tell: true })).data).toMatchObject({ state: "failed", why: expect.stringContaining("signs in only programs that it knows") });
  // What goes wrong inside the protocol is told in plain words, without a command of the terminal.
  service.breaks();
  expect((await page.post("sign-in", { word: await wanted(page, "third"), tell: true })).data).toMatchObject({ state: "failed",
    why: "AMC and this service could not agree on a way to sign in. Nothing changed. Ask the service for a key, and add it with that key." });
}, 120_000);

it("two programs share a sign-in, so signing out names the other one before anything ends", async () => {
  const folder = f.folder("a"), page = mcpPage(folder);
  for (const name of ["pages", "wiki"]) {
    const open = (await page.post("sign-in", { word: await named(page, name), tell: true })).data;
    await browser(open.address);
    const { word, seen } = await news(page, open.word, open.address);
    expect((await page.post("allow", { word, seen, tools: [{ name: "find_page", kind: "WRITE_LOW" }] })).data).toMatchObject({ name: `user:${name}`, on: true });
  }
  const { sha256 } = (await page.list()).find(({ id }) => id === "pages"), both = async () => (await page.list()).map(({ id, signedIn }) => [id, signedIn]).sort();
  expect((await page.post("user%3Apages/sign-out", { sha256 })).data).toEqual({ state: "asks", others: ["wiki"] });
  expect(await both()).toEqual([["pages", true], ["wiki", true]]);
  expect((await page.post("user%3Apages/sign-out", { sha256, sure: true })).data).toEqual({ state: "signed-out", others: ["wiki"], recorded: true });
  expect(await both()).toEqual([["pages", false], ["wiki", false]]);
}, 120_000);

it("nobody comes back in five minutes", async () => {
  const page = mcpPage(f.folder("a")), word = await named(page);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const asked = page.post("sign-in", { word, tell: true });
  const open = (await asked).data;
  vi.advanceTimersByTime(5 * 60_000 + 1);
  vi.useRealTimers();
  expect(await news(page, open.word, open.address)).toMatchObject({ state: "failed", why: "Nobody finished the sign-in, so nothing changed. Press Sign in to start again." });
}, 60_000);
