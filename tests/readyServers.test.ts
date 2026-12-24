/** The ready list: a name alone is enough, AMC says whose address it is, and nobody is called for it. */
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { READY_SERVERS } from "../src/mcp/readyServers.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { mcpPage } from "./helpers/mcpPage.js";

let f: ReturnType<typeof mcpFolders>;
afterEach(() => { f.end(); });

test("each entry passes the checks of the form, brings no kind and no key, and opening the list calls nobody", async () => {
  f = mcpFolders();
  const folder = f.folder("ready"), { list, post, said } = mcpPage(folder), called = vi.spyOn(globalThis, "fetch");
  await list();
  expect(JSON.parse(said[0]!).data.ready).toEqual(READY_SERVERS);
  for (const one of READY_SERVERS) {
    expect(Object.keys(one).sort()).toEqual(["id", "keys", "looked", "name", "page", "url", "wants", "what"]);
    expect([new URL(one.url).protocol, new URL(one.page).protocol, /^2\d{3}-\d\d-\d\d$/.test(one.looked)], one.id).toEqual(["https:", "https:", true]);
    const plan = await post("plan", { name: one.id, scope: "user", keys: one.keys, url: one.url });
    expect(plan.error, one.id).toBeUndefined();
    expect(plan.data, one.id).toMatchObject({ id: one.id, notes: [], runs: { address: new URL(one.url).href }, keys: one.keys.map(name => ({ name, saved: false })) });
  }
  expect(called).not.toHaveBeenCalled();
});

test("in the terminal the name of a ready service is enough, and one with a key says how to save it", async () => {
  f = mcpFolders();
  const folder = f.folder("ready"), called = vi.spyOn(globalThis, "fetch"), saved = (id: string) => JSON.parse(readFileSync(join(f.home, "mcp", `${id}.json`), "utf8")).server;
  const notion = await f.amc(folder, "add", "notion");
  expect([notion.code, saved("notion")]).toEqual([0, expect.objectContaining({ url: "https://mcp.notion.com/mcp" })]);
  expect(notion.err).toContain("The address of Notion: https://mcp.notion.com/mcp");
  expect(notion.err).toContain("These services belong to other companies.");
  const github = await f.amc(folder, "add", "github");
  expect([github.code, github.err]).toEqual([1, expect.stringMatching(/It wants a key: .*amc credentials set GITHUB_TOKEN\. Then add --header-ref Authorization=GITHUB_TOKEN/)]);
  expect((await f.amc(folder, "add", "github", "--header-ref", "Authorization=GITHUB_TOKEN")).code).toBe(0);
  expect(saved("github")).toMatchObject({ url: "https://api.githubcopilot.com/mcp/", headerRefs: { Authorization: "GITHUB_TOKEN" } });
  // A person who says what to add is not overruled by a name of the list.
  expect((await f.amc(folder, "add", "linear", "https://linear.example/mcp")).code).toBe(0);
  expect(saved("linear").url).toBe("https://linear.example/mcp");
  expect((await f.amc(folder, "add", "nothing-known")).err).toContain("Without an address AMC knows: notion, linear, github, sentry, stripe, microsoft-learn, deepwiki.");
  expect(called).not.toHaveBeenCalled();
});
