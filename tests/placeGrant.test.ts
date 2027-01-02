/** A folder or an address for the agents: the owner reads the change, signs it, and nothing else in the list moves. */
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import { signToolsConfig, loadVerifiedToolsConfigSnapshot, validateToolRequest } from "../src/toolhub/toolhubValidators.js";
import { lockVault } from "../src/vault/vault.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { mcpPage, PAGE_PASSWORD } from "./helpers/mcpPage.js";

let f: ReturnType<typeof mcpFolders>;
afterEach(() => f.end());

const LIST = `# The rules of this practice
tools:
  version: 1
  denyByDefault: true
  allowedTools:
    # reading
    - name: fs.read   # for everybody
      actionClass: READ_ONLY
      allow:
        # only what they need
        paths: ["./Plans/**"]
      deny:
        paths: ["**/.amc/**", "Letters/closed/**"]

    # listing names
    - name:   ls
      actionClass: "READ_ONLY"
    - name: http.fetch
      actionClass: NETWORK_EXTERNAL
      denyByDefault: true
      allow:
        hostAllowlist:
          - news.example.org
# the end
`;
function begin(list = LIST) {
  f = mcpFolders();
  const folder = f.folder("places"), file = join(folder, ".amc", "tools.yaml"), page = mcpPage(folder);
  writeFileSync(file, list); signToolsConfig(folder);
  mkdirSync(join(folder, "Letters", "2026"), { recursive: true });
  const read = () => readFileSync(file, "utf8");
  const tools = () => { const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(folder); expect(signatureValid).toBe(true); return new Map(config!.tools.allowedTools.map(tool => [tool.name, tool])); };
  /** Asked the way every call of a chat is asked. */
  const may = (name: string, args: Record<string, unknown>) => { const tool = tools().get(name); return tool !== undefined && validateToolRequest({ workspace: folder, tool, args }).ok; };
  const look = (step: object) => page.post("place", { step });
  const sign = (step: object, digest: string, password = PAGE_PASSWORD) => page.post("place/sign", { step, digest, password });
  const both = async (step: object) => { const seen = await look(step); expect(seen.error).toBeUndefined(); expect((await sign(step, seen.data.digest)).error).toBeUndefined(); return seen.data; };
  return { folder, page, read, tools, may, look, sign, both };
}

test("a folder only to read: one line changes, and an agent may read there and not save", async () => {
  const { read, may, both, look, folder } = begin(), step = { give: "folder", place: "Letters", save: false };
  expect(may("fs.read", { path: "Letters/2026/a.txt" })).toBe(false);
  expect(read()).toBe(LIST);
  const seen = await both(step);
  expect(seen).toMatchObject({ state: "change", tools: ["fs.read"], gone: [], still: false, tried: false });
  expect(seen.diff).toMatch(/^\+.*\.\/Letters\/\*\*/m);
  const [head, tail] = [LIST.slice(0, LIST.indexOf("fs.read")), LIST.slice(LIST.indexOf("    # listing names"))];
  expect(read().startsWith(head)).toBe(true); expect(read().endsWith(tail)).toBe(true);
  expect(read()).toContain("# for everybody"); expect(read()).toContain("# only what they need");
  expect(may("fs.read", { path: "Letters/2026/a.txt" })).toBe(true);
  expect(may("fs.read", { path: "Letters/closed/a.txt" })).toBe(false);
  expect(may("fs.write", { path: "Letters/2026/a.txt" })).toBe(false);
  expect((await look(step)).data).toMatchObject({ state: "already", diff: "" });
  const ledger = openLedger(folder);
  try {
    const rows = ledger.getAllEvents().map(({ meta_json }) => JSON.parse(meta_json) as Record<string, any>).filter(({ auditType }) => auditType === "TOOL_PLACE_CHANGED");
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).toContain('"give":"folder"'); expect(JSON.stringify(rows[0])).toContain('"username":"asha"'); expect(JSON.stringify(rows[0])).not.toContain(PAGE_PASSWORD);
  } finally { ledger.close(); }
}, 60_000);

test("a folder to read and save brings the tools that were missing, with the closed files closed", async () => {
  const { may, both, tools } = begin();
  expect(await both({ give: "folder", place: "./Letters/2026/", save: true })).toMatchObject({ tools: ["fs.read", "fs.write", "fs.edit"] });
  for (const name of ["fs.read", "fs.write", "fs.edit"]) {
    expect(may(name, { path: "Letters/2026/a.txt" }), name).toBe(true);
    expect(may(name, { path: "Letters/a.txt" }), name).toBe(false);
  }
  expect(may("fs.write", { path: "Letters/2026/.env" })).toBe(false);
  expect([...tools().keys()]).toEqual(["fs.read", "ls", "http.fetch", "fs.write", "fs.edit"]);
}, 60_000);

test("an address opens for chats and for the tool that the list has already", async () => {
  const { may, both, tools } = begin();
  expect(await both({ give: "web", place: "Clinic.example.org" })).toMatchObject({ tools: ["web_fetch", "http.fetch"], tried: true });
  expect(tools().get("web_fetch")!.allow!.hostAllowlist).toEqual(["clinic.example.org"]);
  expect(may("http.fetch", { url: "https://clinic.example.org/a", method: "GET" })).toBe(true);
  expect(may("http.fetch", { url: "https://other.example.org/a", method: "GET" })).toBe(false);
}, 60_000);

test("a place that is taken away is gone, and its last tool does not stay behind without a border", async () => {
  const { may, both, tools, look, read } = begin();
  await both({ give: "folder", place: "Plans/old", save: true });
  expect(await both({ take: "folder", place: "./Plans/**" })).toMatchObject({ tools: ["fs.read"], gone: ["fs.read"], still: false });
  expect(may("fs.write", { path: "Plans/old/a.txt" })).toBe(true);
  expect(await both({ take: "folder", place: "./Plans/old/**" })).toMatchObject({ gone: ["fs.write", "fs.edit"], still: false });
  expect([...tools().keys()]).toEqual(["ls", "http.fetch"]);
  expect(read()).toContain("# listing names\n    - name:   ls");
  expect(await both({ take: "web", place: "news.example.org" })).toMatchObject({ gone: ["http.fetch"] });
  expect(await look({ take: "web", place: "news.example.org" })).toMatchObject({ status: 409, code: "MCP_RULES_CHANGED" });
}, 60_000);

test("what agents may not have, who may not ask, and a list that moved", async () => {
  const { folder, look, sign, read, page } = begin();
  symlinkSync(f.temp("outside"), join(folder, "way-out")); writeFileSync(join(folder, "a-file"), ""); mkdirSync(join(folder, "secrets"));
  const before = read(), words = "Agents may not have this place. Choose a folder inside this workspace, or one plain host name.";
  for (const place of ["../other", "/etc", ".amc", ".", "Letters/../..", "Letters/**", "*", "a\nb", "way-out", "a-file", "Letters/closed", ".git", " Letters"]) {
    expect(await look({ give: "folder", place, save: true }), place).toMatchObject({ status: 400, error: words });
  }
  expect(await look({ give: "folder", place: "secrets", save: true })).toMatchObject({ error: words });
  for (const place of ["*", "*.example.org", "localhost", "127.0.0.1", "[::1]", "mac.local", "db.internal", "https://a.example.org", "a.example.org:8080", "a.example.org/x", "u@a.example.org", "org"]) {
    expect(await look({ give: "web", place }), place).toMatchObject({ status: 400, error: words });
  }
  const step = { give: "folder", place: "Letters", save: false }, { digest } = (await look(step)).data;
  for (const other of [mcpPage(folder, { from: "10.0.0.9" }), mcpPage(folder, { demo: true })]) {
    expect(await other.post("place", { step })).toMatchObject({ status: 403, code: "OWNER_HERE_ONLY" });
    expect(await other.post("place/sign", { step, digest, password: PAGE_PASSWORD })).toMatchObject({ status: 403, code: "OWNER_HERE_ONLY" });
  }
  expect(await sign(step, digest, "a wrong one")).toMatchObject({ status: 403, code: "PASSWORD_WRONG" });
  expect(await sign(step, "0".repeat(64))).toMatchObject({ status: 409, error: "Somebody changed the rules while you were reading. Look at the change again." });
  expect(await look({ ...step, more: 1 })).toMatchObject({ status: 400 });
  lockVault(folder); vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  expect(await sign(step, digest)).toMatchObject({ code: "VAULT_LOCKED" });
  expect(read()).toBe(before);
  writeFileSync(join(folder, ".amc", "tools.yaml"), before.replace("Plans", "Else"));
  expect(await look(step)).toMatchObject({ code: "MCP_NO_TOOL_LIST" });
  expect(page.said.join("")).not.toContain(PAGE_PASSWORD);
}, 60_000);

test("a place that another line still covers says so", async () => {
  const { look } = begin(LIST.replace('["./Plans/**"]', '["./**", "./Plans/**"]'));
  expect((await look({ take: "folder", place: "./Plans/**" })).data).toMatchObject({ gone: [], still: true });
  expect((await look({ give: "folder", place: "Letters", save: false })).data).toMatchObject({ state: "already" });
}, 60_000);

test("a list that lets unnamed tools run, or that AMC cannot read back, stays as it is", async () => {
  const open = begin(LIST.replace("denyByDefault: true\n  allowed", "denyByDefault: false\n  allowed"));
  expect(await open.look({ take: "folder", place: "./Plans/**" })).toMatchObject({ status: 409, code: "MCP_LIST_BY_HAND" });
  f.end();
  const flow = begin('tools: {version: 1, denyByDefault: true, allowedTools: [{name: fs.read, actionClass: READ_ONLY, allow: {paths: ["./Plans/**"]}}]}\n');
  expect(await flow.look({ give: "folder", place: "Letters", save: false })).toMatchObject({ code: "MCP_LIST_BY_HAND" });
}, 60_000);
