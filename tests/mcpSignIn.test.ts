import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { nativeMcpSignIns } from "../src/setup/nativeMcpConfig.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { ACCESS, practiceService, REFRESH } from "./helpers/practiceService.js";
import { answerAtTerminal } from "./helpers/terminalAnswers.js";

let f: ReturnType<typeof mcpFolders>, service: Awaited<ReturnType<typeof practiceService>>;
beforeEach(async () => { f = mcpFolders(); service = await practiceService(); });
afterEach(async () => { f.end(); await service.close(); });

/** The person opens the address that AMC shows, and the service sends them back to this computer. */
function browser(): void {
  const say = f.said.getMockImplementation()!;
  f.said.mockImplementation((...words: unknown[]) => {
    say(...words);
    const address = /^http:\/\/127\.0\.0\.1:\d+\/authorize\S*$/m.exec(words.join(" "))?.[0];
    if (address) void fetch(address).then(answer => answer.text());
  });
}
const signIns = (folder: string) => nativeMcpSignIns({ workspace: folder }).resourcesFor(new URL(service.address));

it("signs in on the way when a service asks for it, and out again without calling anybody", async () => {
  const folder = f.folder("a"), person = answerAtTerminal(["yes", "yes"]); browser();
  const added = await f.amc(folder, "add", "pages", service.address);
  expect(added.code, added.err).toBe(0);
  expect(person.said()).toContain("pages wants to know which program asks. AMC sends its name and this computer's return address to " + new URL(service.address).host + ", and nothing about you. Type yes to allow it: ");
  expect(added.out).toContain("You are signed in to pages.");
  expect(added.out).toContain("find_page");
  const path = join(f.home, "mcp", "pages.json"), saved = readFileSync(path, "utf8");
  expect(JSON.parse(saved).server.auth).toEqual({ kind: "oauth2", allowDynamicRegistration: true });
  expect(await signIns(folder)).toEqual([service.address]);

  expect((await f.amc(folder, "test", "pages")).out).toMatch(/^pages works · 1 tool · \d+\.\d s$/);
  // A second folder asks for the tools once more, and uses the same sign-in.
  const second = f.folder("b"); answerAtTerminal(["yes"]);
  const before = service.seen.length, looked = await f.amc(second, "review", "pages");
  expect(looked.code, looked.err).toBe(0);
  expect(service.seen.slice(before)).not.toContain("GET /authorize");
  expect(readFileSync(path, "utf8")).toBe(saved);

  // Another program at the same service loses the sign-in too, so AMC names it first.
  answerAtTerminal(["yes"]);
  expect((await f.amc(folder, "add", "pages-too", service.address, "--client-id", "practice-client")).code).toBe(0);
  const calls = service.seen.length, out = await f.amc(folder, "logout", "pages");
  expect(out.out).toContain("pages-too uses the same sign-in, so it ends there too.");
  expect(out.out).toContain("You are signed out of pages on this computer.");
  expect(service.seen).toHaveLength(calls);
  expect(await signIns(folder)).toEqual([]);
  expect((await f.amc(folder, "logout", "pages")).out).toBe("You are not signed in to pages.");

  const tested = await f.amc(folder, "test", "pages");
  expect(tested.code).toBe(1);
  expect(tested.out).toBe("pages wants a sign-in: amc mcp login pages");
  answerAtTerminal([]);
  const again = await f.amc(folder, "login", "pages");
  expect(again.code, again.err).toBe(0);
  expect(again.out).toContain("Its tools are the ones you allowed.");

  const { rows, text } = f.rows(folder), host = new URL(service.address).host;
  expect(rows.filter(row => String(row.status).startsWith("signed-")).map(({ serverId, status, reason }) => [serverId, status, reason])).toEqual([
    ["pages", "signed-in", `${host}, rights: read_pages write_pages`], ["pages", "signed-out", `${host}, rights: read_pages write_pages`],
    ["pages", "signed-in", `${host}, rights: read_pages write_pages`]]);
  for (const secret of [ACCESS, REFRESH, "synthetic-code"]) for (const place of [text, saved, added.out, added.err, again.out]) expect(place).not.toContain(secret);
}, 240_000);

it("tells a service nothing about AMC when nobody says yes to that", async () => {
  const folder = f.folder("a"); browser();
  answerAtTerminal(["no"]);
  const no = await f.amc(folder, "add", "pages", service.address);
  expect(no.code).toBe(1);
  expect(no.err).toContain("AMC did not register with this service, so there is no sign-in.");
  // Without a person there is no question, and so no registration either, also when --yes allows the tools.
  answerAtTerminal([]); Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
  const alone = await f.amc(folder, "add", "pages", service.address, "--yes");
  expect(alone.code).toBe(1);
  expect(alone.err).toContain("pages wants a sign-in, and that needs a person at a terminal.");
  expect(service.seen).not.toContain("POST /register");
  expect(service.seen).not.toContain("GET /authorize");
  expect(existsSync(join(f.home, "mcp", "pages.json"))).toBe(false);
}, 120_000);

it("asks for a client ID when the service signs in only programs that it knows, and takes one", async () => {
  const folder = f.folder("a"); browser(); service.knowsOnlyItsOwn();
  answerAtTerminal([]);
  const refused = await f.amc(folder, "add", "pages", service.address);
  expect(refused.err).toContain("ask the service for a client ID and give it with --client-id");
  answerAtTerminal(["yes"]);
  const added = await f.amc(folder, "add", "pages", service.address, "--client-id", "my-own-client");
  expect(added.code, added.err).toBe(0);
  expect(JSON.parse(readFileSync(join(f.home, "mcp", "pages.json"), "utf8")).server.auth).toEqual({ kind: "oauth2", clientId: "my-own-client" });
}, 120_000);
