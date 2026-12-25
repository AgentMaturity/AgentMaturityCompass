import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { everything, folder, listText, press, refused, removeFolders, sign, view } from "./helpers/aiRules.js";
import * as managed from "../src/managed/managedFloor.js";
import * as residency from "../src/residency/checkEgress.js";
import { tryCall } from "../src/rules/tryCall.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import type { ToolDefinition, ToolsConfig } from "../src/toolhub/toolsSchema.js";
import { webFetchTool } from "../src/tools/builtin/webFetchTool.js";

const lineOf = (dir: string, tool = "web_fetch"): ToolDefinition | undefined => (YAML.parse(listText(dir)) as ToolsConfig).tools.allowedTools.find(({ name }) => name === tool);
const site = (name: string, on = true, use: "pages" | "search" = "pages") => ({ site: { name, on, for: use } });
const SITE = "docs.python.org", TRIED = "AMC only simulates it, also after a yes. A yes never runs this kind of action here.";
const webRow = async (dir: string) => (await view(dir)).rows.find(({ id }) => id === "web");
/** What the tool itself says about an address, in the mode that opens nothing. */
async function opens(dir: string, url: string): Promise<boolean> {
  try { return (await webFetchTool({ record: () => undefined }).body({ workspace: dir, effectiveMode: "SIMULATE", arguments: { url } } as never) as { ok: boolean }).ok; }
  catch { return false; }
}

beforeEach(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "site-rules"); vi.stubGlobal("fetch", () => { throw new Error("no test calls the internet"); }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); removeFolders(); });

test("the first site switches the tool on, for exactly this name and nothing below or beside it", async () => {
  const dir = folder();
  expect(await webRow(dir)).toMatchObject({ on: false, sentence: "No. An AI cannot open web pages here." });
  const before = everything(dir), seen = (await press(dir, site(SITE))).data!;
  expect(everything(dir)).toEqual(before);
  expect(seen.words).toEqual([`Switched on: Read a web page. Only tried out in this folder, also after a yes. Agents may open pages on: ${SITE}.`]);
  expect(seen.weaker).toEqual([`Agents may use one more tool: Read a web page. Agents may open pages on: ${SITE}. An address can carry words out of this folder.`]);
  expect(seen.also, JSON.stringify(seen.also)).toContain(`A page on ${SITE}: ${TRIED}`);
  await sign(dir, site(` HTTPS://Docs.Python.org./ `));
  expect(lineOf(dir)).toEqual({ name: "web_fetch", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: [SITE] } });
  expect((await view(dir)).sites).toEqual({ ownYes: { ask: false, on: false, refusal: "Make your account first. Then AMC knows whose yes it is." }, pages: [SITE], search: [], broad: [] });
  expect([await opens(dir, `https://${SITE}/3/`), await opens(dir, `https://evil.${SITE}/`), await opens(dir, `https://${SITE}.evil.example/`), await opens(dir, `http://${SITE}/`)]).toEqual([true, false, false, false]);
  for (const other of [`https://evil.${SITE}/`, `https://${SITE}.evil.example/`, `http://${SITE}/`]) expect(tryCall(dir, { text: other }).rows[0]!.sentence).toBe("This site is not on the list.");
}, 60_000);

test("a second site is less strict and needs its own yes, and without the last site nothing opens", async () => {
  const list = startingToolsConfig(), dir = folder({ tools: { ...list.tools, allowedTools: [...list.tools.allowedTools, { name: "web_fetch", actionClass: "NETWORK_EXTERNAL", maxBytes: 5000, allow: { hostAllowlist: [SITE] } }] } });
  expect((await press(dir, site(SITE))).code).toBe("NOTHING_TO_CHANGE");
  const signed = await sign(dir, site("nodejs.org"));
  expect(signed.weaker).toEqual(["Agents may open pages on: nodejs.org. An address can carry words out of this folder."]);
  expect(signed.words).toEqual(["Agents may open pages on: nodejs.org."]);
  const less = await sign(dir, site(SITE, false));
  expect([less.words, less.weaker]).toEqual([[`Agents can no longer open pages on: ${SITE}.`], []]);
  expect((await press(dir, site(SITE, false))).code).toBe("NOTHING_TO_CHANGE");
  await sign(dir, site("nodejs.org", false));
  expect([lineOf(dir), await opens(dir, "https://nodejs.org/")]).toEqual([undefined, false]);
  // It comes back with its last limits, and with none of the earlier sites.
  await sign(dir, site("example.org"));
  expect(lineOf(dir)).toMatchObject({ maxBytes: 5000, allow: { hostAllowlist: ["example.org"] } });
}, 60_000);

test("AMC says why it does not take an address, writes nothing, and never repeats what was typed", async () => {
  const dir = folder(), before = everything(dir), inside = "AMC does not open addresses inside your own network.", only = "Write only the name of the site, for example docs.python.org.";
  const cases: readonly (readonly [string, string])[] = [
    ...["localhost", "LOCALHOST.", "app.localhost", "router", "printer.local", "wiki.corp", "metadata.google.internal", "127.0.0.1", "127.1", "0x7f.1", "2130706433", "0177.0.0.1", "10.0.0.8", "192.168.1.1", "169.254.169.254", "0.0.0.0",
      "[::1]", "https://[::ffff:127.0.0.1]/", "[fd00::1]", "[fe80::1]", "http://localhost:8080"].map((name) => [name, inside] as const),
    ["8.8.8.8", "Write the name of the site, not its number."], ["*.python.org", "Write each name by itself. A name opens only this site and no site below it."],
    ["ana:geheim@docs.python.org", "Leave out the name and the password in this address."],
    ...["docs.python.org/3/", "docs.python.org?q=1", "docs.python.org#a", "docs.python.org:8443", "http://docs.python.org", "ftp://docs.python.org", "docs.python.org nodejs.org", "a_b.example.org", " ", "https://"].map((name) => [name, only] as const)
  ];
  for (const [name, words] of cases) expect([name, ...refused(await press(dir, site(name)))]).toEqual([name, 409, "NOT_POSSIBLE", words]);
  vi.spyOn(residency, "networkToolRefused").mockReturnValue(true);
  expect((await press(dir, site(SITE))).error).toBe("The rules about where data may go do not allow this site.");
  vi.restoreAllMocks();
  vi.spyOn(managed, "managedFloorDenial").mockReturnValue("closed" as never);
  expect((await press(dir, site(SITE))).error).toBe("Your organisation does not allow this tool on this computer.");
  vi.restoreAllMocks();
  expect(everything(dir)).toEqual(before);
}, 60_000);

test("a service to search with has its own list, and the names of other programs stay as they are", async () => {
  const list = startingToolsConfig(), dir = folder({ tools: { ...list.tools, allowedTools: [...list.tools.allowedTools, { name: "http.fetch", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: ["api.example.org"] } }] } });
  const signed = await sign(dir, site("search.example.org", true, "search"));
  expect(signed.words[0]).toBe("Switched on: Search the web. Only tried out in this folder, also after a yes. Agents may search with: search.example.org.");
  expect((await view(dir)).sites).toEqual({ ownYes: { ask: false, on: false, refusal: "Make your account first. Then AMC knows whose yes it is." }, pages: [], search: ["search.example.org"], broad: ["api.example.org"] });
  expect([lineOf(dir), lineOf(dir, "http.fetch")!.allow]).toEqual([undefined, { hostAllowlist: ["api.example.org"] }]);
}, 60_000);
