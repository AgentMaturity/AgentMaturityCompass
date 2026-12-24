import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { mcpFolders } from "./helpers/mcpFolder.js";

/** `amc mcp test`: which tool programs work in this folder, and why one does not. */
const SERVER = String.raw`
const fs = require('node:fs'), path = require('node:path');
fs.appendFileSync(path.join(__dirname, 'starts.log'), process.argv[2] + '\n');
if (fs.existsSync(path.join(__dirname, process.argv[2] + '.broken'))) { console.error('Error: connect ECONNREFUSED 127.0.0.1:5432\u001b[31m\n    at somewhere (file.js:1)\n\nNode.js v0'); process.exit(1); }
const tools = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'tools.json'), 'utf8')).map(name => ({name, description: 'About ' + name, inputSchema: {type:'object',properties:{},additionalProperties:false}}));
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line); if (request.id === undefined) return;
  const result = request.method === 'initialize' ? {protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'notes',version:'1'}}
    : request.method === 'tools/list' ? {tools: tools()} : {};
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\n');
});`;

let f: ReturnType<typeof mcpFolders>;
beforeEach(() => { f = mcpFolders(); Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true }); });
afterEach(() => { f.end(); });

it("says for each one whether it works, and why not, and starts none that this folder does not allow", async () => {
  const folder = f.folder("a"), tools = (names: string[]) => writeFileSync(join(folder, "tools.json"), JSON.stringify(names));
  writeFileSync(join(folder, "server.cjs"), SERVER); tools(["find_note", "add_note"]);
  expect((await f.amc(folder, "test")).out).toContain("No tool programs yet. Add one: amc mcp add <name>");
  for (const id of ["notes", "db"]) { const added = await f.amc(folder, "add", id, "--yes", "--", "node", "server.cjs", id); expect(added.code, added.err).toBe(0); }
  expect((await f.amc(folder, "add", "later", "--", "node", "server.cjs", "later")).code).toBe(0);
  writeFileSync(join(folder, "db.broken"), "");
  writeFileSync(join(folder, "starts.log"), "");

  const tested = await f.amc(folder, "test");
  expect(tested.code).toBe(1);
  expect(tested.out.split("\n")).toEqual([
    "db did not start: Error: connect ECONNREFUSED 127.0.0.1:5432\\u001b[31m",
    "later is not allowed in this folder yet: amc mcp review later",
    expect.stringMatching(/^notes works · 2 tools · \d+\.\d s$/)]);
  expect(readFileSync(join(folder, "starts.log"), "utf8")).toBe("db\nnotes\n");
  // Another program that reads the answer gets no words of the program, and neither does the record.
  const json = await f.amc(folder, "test", "db", "--json");
  expect(JSON.parse(json.out)).toEqual({ ok: false, servers: [{ id: "db", scope: "user", state: "failed" }] });
  const { rows, text } = f.rows(folder);
  expect(rows.filter(row => row.reason === "amc mcp test").map(row => [row.serverId, row.status])).toEqual([["db", "tools-read"], ["notes", "tools-read"], ["db", "tools-read"]]);
  expect(text).not.toContain("ECONNREFUSED");

  tools(["find_note", "add_note", "share_note"]);
  expect((await f.amc(folder, "test", "notes")).out).toBe("notes changed since your yes: added share_note. Look again: amc mcp review notes");
  tools(["find_note", "add_note"]);
  const works = await f.amc(folder, "test", "notes");
  expect(works.code).toBe(0);
  const login = await f.amc(folder, "login", "notes");
  expect(login.err).toBe("notes is a program on this computer. It has no sign-in in AMC.");
}, 240_000);
