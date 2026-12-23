/**
 * The addresses for bringing things over: what they answer, whom they refuse, what a copy writes and what it leaves alone,
 * what stands in the record, and how a copy is taken back. The preview itself is in bringPreview.test.ts.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleBringRoute } from "../src/api/bringRouter.js";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { setApiLogSink } from "../src/api/requestContext.js";
import { bringPlaces } from "../src/importers/bringFinder.js";
import { followHouse } from "../src/org/houseEvents.js";
import { openLedger } from "../src/ledger/ledger.js";
import { listScopedMcpConfigs, scopedMcpDirs } from "../src/mcp/mcpScopes.js";
import { listSkills } from "../src/skills/skillDesk.js";
import type { LocalOwner } from "../src/studio/localOwner.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { acceptSkillForTest } from "./helpers/homeSkill.js";
import { madeUpHome, madeUpKeys, putFiles, stateOf } from "./helpers/otherPrograms.js";
import { callRoute } from "./helpers/routeCall.js";

const started: string[] = [];
vi.mock("node:child_process", async original => {
  const real = await original<typeof import("node:child_process")>(), seen: Record<string, unknown> = {};
  for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const) {
    seen[name] = (...input: unknown[]) => { started.push(String(input[0])); return (real[name] as (...all: unknown[]) => unknown)(...input); };
  }
  return { ...real, ...seen };
});

vi.mock("../src/studio/studioAudit.js", async original => {
  const real = await original<typeof import("../src/studio/studioAudit.js")>();
  return { ...real, writeStudioAuditEventAsync: async (...input: Parameters<typeof real.writeStudioAuditEventAsync>) => {
    if (!recording) throw new Error("no row can be written");
    return real.writeStudioAuditEventAsync(...input);
  } };
});

let base: string, home: string, workspace: string, amcHome: string, log: string[], signedIn: boolean, writable: boolean, recording: boolean;
beforeEach(() => {
  clearAgentMarkersForTest();
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-bring-routes-")));
  home = join(base, "home"); workspace = join(base, "ws"); amcHome = join(base, "amc-home");
  mkdirSync(home); mkdirSync(workspace);
  for (const [name, value] of Object.entries({ HOME: home, AMC_HOME: amcHome, AMC_CLAUDE_HOME: join(home, ".claude"), AMC_VAULT_PASSPHRASE: "bring-routes-fixture" })) vi.stubEnv(name, value);
  for (const place of Object.values(bringPlaces())) expect(place.startsWith(home)).toBe(true);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  log = []; signedIn = true; writable = true; recording = true;
  setApiLogSink(line => { log.push(JSON.stringify(line)); });
  started.length = 0;
});
afterEach(() => { setApiLogSink(null); vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

const owner: LocalOwner = { userId: "u-asha", username: "asha", confirm: async () => { throw new Error("no password is asked for here"); } };
async function send(method: string, path = "", body?: unknown, who: LocalOwner | null = owner) {
  const nativeTasks = { ...(who ? { owner: who } : {}), executionAllowed: () => writable } as NativeTaskApiContext, revalidateAuthority = () => signedIn;
  const context = who ? { workspace, nativeTasks, revalidateAuthority } : { get workspace(): string { throw new Error("read before the owner was checked"); }, nativeTasks, revalidateAuthority };
  const { handled, status, headers, body: text, json } = await callRoute((pathname, verb, req, res) => handleBringRoute(pathname, verb, req, res, context), workspace, method, `/api/v1/bring${path}`, body);
  return { handled, status, headers, text, data: json?.data, code: (json as { code?: string } | undefined)?.code, error: json?.error };
}
type Item = { id: string; kind: string; name: string };
const found = async (from = "claude-code"): Promise<Item[]> => (await send("GET")).data.found.find((one: { id: string }) => one.id === from).items;
/** Shows these things and then copies them, as the page does. */
async function copy(from = "claude-code", which: (one: Item) => boolean = () => true) {
  const items = (await found(from)).filter(which).map(one => one.id), { digest } = (await send("POST", "/preview", { from, items })).data;
  return send("POST", "/apply", { from, items, digest });
}
const named = (...names: string[]) => (one: Item): boolean => names.includes(one.name);
const cards = () => Object.fromEntries(listSkills(workspace).skills.map(one => [`${one.name}, ${one.from}`, one.state]));
const rows = (): Record<string, unknown>[] => {
  const ledger = openLedger(workspace, { readonly: true });
  try { return (ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type = 'audit' ORDER BY rowid").pluck().all() as string[]).map(row => JSON.parse(row) as Record<string, unknown>).filter(row => String(row.auditType).startsWith("BRING_")); }
  finally { ledger.close(); }
};
/** One digest over the digests of all things in the list of a copy: what its signed row holds. */
const overAll = (undo: string): string => sha256Hex((JSON.parse(readFileSync(join(amcHome, "state", "bring", `${undo}.json`), "utf8")) as { added: { digest: string }[] }).added.map(one => one.digest).join("\n"));
/** Every file below a folder, as text. */
const everything = (dir: string): string => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(one => one.isFile()).map(one => readFileSync(join(one.parentPath, one.name), "latin1")).join("\n") : "";

describe("looking", () => {
  it("answers names and counts of what is there, and copies nothing", async () => {
    madeUpHome(home);
    const before = stateOf(home), { status, headers, data } = await send("GET");
    expect([status, headers["cache-control"], stateOf(home), existsSync(join(amcHome, "skills"))]).toEqual([200, "no-store", before, false]);
    expect(data.found.map((one: { id: string; name: string; items: unknown[] }) => [one.id, one.name, one.items.length])).toEqual([["claude-code", "Claude Code", 12], ["codex", "Codex", 4]]);
    expect(data.found[0].items[0]).toEqual({ id: "instructions:.claude/CLAUDE.md", kind: "instructions", name: "CLAUDE.md", size: expect.any(Number) });
    expect(data.found[0].stays).toContainEqual({ what: "Allow rules", why: expect.any(String) });
  });

  it("withholds a preview when the session ends while reading the files", async () => {
    madeUpHome(home);
    const items = [(await found()).find(named("letters"))!.id];
    setImmediate(() => { signedIn = false; });
    const result = await send("POST", "/preview", { from: "claude-code", items });
    expect(result.status).toBe(0);
    expect(result.text).not.toContain("letters");
  });

  it("says in every answer on the way what never comes along", async () => {
    madeUpHome(home);
    const { stays } = (await send("GET")).data.found[0], items = [(await found()).find(named("letters"))!.id];
    expect(stays.map((one: { what: string }) => one.what)).toEqual(["Keys and sign-ins", "Hooks", "What it starts by itself", "Allow rules", "Old chats", "1 tool program of a single project"]);
    const shown = (await send("POST", "/preview", { from: "claude-code", items })).data;
    expect(shown.stays).toEqual(stays);
    expect((await send("POST", "/apply", { from: "claude-code", items, digest: shown.digest })).data.stays).toEqual(stays);
  });

  it("is for the owner only, and refuses everybody else before anything is read", async () => {
    madeUpHome(home);
    for (const [method, path, body] of [["GET", ""], ["POST", "/preview", { from: "claude-code", items: ["skill:.claude/skills/letters"] }], ["POST", "/apply", {}], ["POST", "/undo", {}], ["POST", "/pasted", { text: "I like tea" }]] as const) {
      const { status, code, text } = await send(method, path, body, null);
      expect([status, code], `${method} ${path}`).toEqual([403, "ACCOUNT_NEEDED"]);
      expect(text).not.toMatch(/letters|tea/);
    }
  });

  it("does not understand a wrong request, and leaves other addresses alone", async () => {
    madeUpHome(home);
    const id = "skill:.claude/skills/letters", digest = "0".repeat(64);
    for (const [path, body] of [["/preview", { from: "cursor", items: [id] }], ["/preview", { from: "codex", items: [] }], ["/preview", { from: "claude-code", items: [id, id] }], ["/preview", { from: "claude-code", items: [id], digest }],
      ["/apply", { from: "claude-code", items: [id] }], ["/apply", { from: "claude-code", items: [id], digest, force: true }], ["/undo", { undo: 1 }], ["/pasted", {}]] as const) {
      const { status, code } = await send("POST", path, body);
      expect([status, code], JSON.stringify(body)).toEqual([400, "INPUT_INVALID"]);
    }
    expect([(await send("GET", "/preview")).handled, (await send("POST", "/other", {})).handled, (await send("DELETE", "")).handled]).toEqual([false, false, false]);
  });
});

describe("a copy", () => {
  it("brings what was shown, lets it wait, starts nothing and leaves the other program as it was", async () => {
    madeUpHome(home);
    const marker = join(base, "started"), settings = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")) as { mcpServers: Record<string, unknown> };
    settings.mcpServers.starter = { command: "/usr/bin/touch", args: [marker] };
    writeFileSync(join(home, ".claude.json"), JSON.stringify(settings));
    const before = stateOf(home), { status, data, text } = await copy();
    expect(status).toBe(200);
    expect(data).toEqual({ brought: 6, of: 8, stays: expect.any(Array), undo: expect.stringMatching(/^[a-f0-9]{32}$/), left: [{ name: "large", why: "It cannot be copied: it is larger than 2 MiB." }, { name: "shared", why: "It is a link, and AMC does not follow links." }],
      lines: ["CLAUDE.md", "rules/common/testing.md", "rules/style.md", "projects/-work-site/memory/MEMORY.md", "projects/-work-site/memory/tone.md"] });
    expect([stateOf(home), started, existsSync(marker)]).toEqual([before, [], false]);
    expect(listSkills(workspace).skills.filter(one => one.name === "letters")).toHaveLength(1);
    expect(cards()).toMatchObject({ "letters, Brought from Claude Code": "waiting", "git:undo, Brought from Claude Code": "waiting", "standup, Brought from Claude Code": "waiting" });
    expect((readdirSync(join(amcHome, "skills", "letters"), { recursive: true }) as string[]).sort()).toEqual(["SKILL.md", "references", "references/tone.md", "scripts", "scripts/send.sh"]);
    expect(readFileSync(join(amcHome, "skills", "letters", "SKILL.md"))).toEqual(readFileSync(join(home, ".claude", "skills", "letters", "SKILL.md")));
    const { entries, problems } = listScopedMcpConfigs(workspace, scopedMcpDirs(workspace));
    expect([problems, entries.map(one => [one.id, one.scope, one.reviewed, one.config.server])]).toEqual([[], [
      ["my-notes", "user", false, { transport: "streamable-http", id: "my-notes", url: "https://notes.example.com/mcp", origin: "https://notes.example.com", headerRefs: { Authorization: expect.stringMatching(/^MCP_MY_NOTES_AUTHORIZATION_[0-9A-F]{8}$/) } }],
      ["starter", "user", false, { id: "starter", command: "/usr/bin/touch", args: [marker] }],
      ["tickets", "user", false, { id: "tickets", command: "npx", args: ["-y", "example-tickets"], envRefs: { TICKETS_KEY: expect.stringMatching(/^MCP_TICKETS_TICKETS_KEY_[0-9A-F]{8}$/) } }]]]);
    const kept = everything(amcHome) + everything(workspace) + log.join("\n") + text;
    for (const value of Object.values(madeUpKeys)) expect(kept.includes(value)).toBe(false);
  }, 60_000);

  it("writes one signed row with who, from where, how many and digests, and no name or text", async () => {
    madeUpHome(home);
    const { data } = await copy("claude-code", named("letters", "standup", "tickets", "CLAUDE.md"));
    expect(rows()).toEqual([expect.objectContaining({ auditType: "BRING_APPLIED", by: "page", user: "u-asha", username: "asha", from: "claude-code", undo: data.undo, skills: 1, commands: 1, tools: 1, digest: overAll(data.undo) })]);
    expect(JSON.stringify(rows())).not.toMatch(/letter|standup|tickets|yesterday/i);
  });

  it("fits into one signed row, however many things it brings", async () => {
    putFiles(home, Object.fromEntries(Array.from({ length: 1_000 }, (_, at) => [`.claude/commands/c${at}.md`, `Say ${at}.\n`])));
    const { status, data } = await copy();
    expect([status, data?.brought, data?.left]).toEqual([200, 1_000, []]);
    const back = await send("POST", "/undo", { undo: data.undo });
    expect([back.status, back.data?.takenBack]).toEqual([200, 1_000]);
    expect(rows().map(row => [row.auditType, row.commands ?? row.things])).toEqual([["BRING_APPLIED", 1_000], ["BRING_UNDONE", 1_000]]);
  }, 300_000);

  it("copies nothing when something changed after it was shown, was never shown, or is gone", async () => {
    madeUpHome(home);
    const items = ["skill:.claude/skills/letters", "tool:tickets"], shown = async () => (await send("POST", "/preview", { from: "claude-code", items })).data.digest as string;
    const refused = async (digest: string) => { const { status, code, error } = await send("POST", "/apply", { from: "claude-code", items, digest }); return [status, code, error]; };
    const no = [409, "BRING_CHANGED", "It changed while you were reading. Open it again."];
    expect(await refused("0".repeat(64))).toEqual(no);
    const first = await shown();
    appendFileSync(join(home, ".claude", "skills", "letters", "references", "tone.md"), "And rude.\n");
    expect(await refused(first)).toEqual(no);
    const second = await shown();
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { tickets: { command: "npx", args: ["-y", "another"], env: { TICKETS_KEY: "x" } } } }));
    expect(await refused(second)).toEqual(no);
    const third = await shown();
    rmSync(join(home, ".claude", "skills", "letters"), { recursive: true });
    expect(await refused(third)).toEqual(no);
    expect([existsSync(join(amcHome, "skills")), existsSync(join(amcHome, "mcp")), rows()]).toEqual([false, false, []]);
  });

  it("takes fewer things than were shown, and lines alone copy nothing", async () => {
    madeUpHome(home);
    const items = (await found()).map(one => one.id), { digest } = (await send("POST", "/preview", { from: "claude-code", items })).data;
    expect((await send("POST", "/apply", { from: "claude-code", items: ["command:.claude/commands/standup.md"], digest })).data).toMatchObject({ brought: 1, of: 1, left: [], lines: [] });
    expect((await send("POST", "/apply", { from: "claude-code", items: ["instructions:.claude/CLAUDE.md"], digest })).data).toMatchObject({ brought: 0, of: 0, left: [], lines: ["CLAUDE.md"], undo: null });
    expect(rows()).toHaveLength(1);
  });

  it("makes AMC's own folder when there is none yet", async () => {
    madeUpHome(home);
    rmSync(amcHome, { recursive: true, force: true });
    expect((await copy("claude-code", named("letters", "tickets"))).data).toMatchObject({ brought: 2, left: [] });
    expect(cards()).toMatchObject({ "letters, Brought from Claude Code": "waiting" });
  });

  it("waits even when a person accepted the same version there before", async () => {
    madeUpHome(home);
    await copy("claude-code", named("letters"));
    acceptSkillForTest(workspace, join(amcHome, "skills", "letters"));
    expect(cards()).toMatchObject({ "letters, Brought from Claude Code": "ready" });
    rmSync(join(amcHome, "skills", "letters"), { recursive: true });
    const { data } = await copy("claude-code", named("letters"));
    expect(cards()).toMatchObject({ "letters, Brought from Claude Code": "waiting" });
    expect((await send("POST", "/undo", { undo: data.undo })).data).toMatchObject({ takenBack: 1, left: [] });
  });

  it("does not switch off a skill that a person accepted where it stands", async () => {
    madeUpHome(home);
    acceptSkillForTest(workspace, join(home, ".claude", "skills", "letters"));
    await copy("claude-code", named("letters"));
    expect(cards()).toMatchObject({ "letters, Claude Code's folder": "ready", "letters, Brought from Claude Code": "waiting" });
  });

  it("goes on when one thing cannot be saved, says which, and writes that down", async () => {
    madeUpHome(home);
    mkdirSync(join(amcHome, "commands"), { recursive: true });
    chmodSync(join(amcHome, "commands"), 0o500);
    try {
      const { data } = await copy("claude-code", named("letters", "standup"));
      expect(data).toMatchObject({ brought: 1, of: 2, left: [{ name: "standup", why: "AMC could not save it in its own folder." }] });
      expect(rows().map(row => [row.auditType, row.step, row.done, row.of])).toEqual([["BRING_APPLIED", undefined, undefined, undefined], ["BRING_INCOMPLETE", "copy", 1, 2]]);
      expect(rows()[1]!.digest).toBe(overAll(data.undo)); // of what did come
      expect((await send("POST", "/undo", { undo: data.undo })).data).toMatchObject({ takenBack: 1, of: 1, left: [] });
    } finally { chmodSync(join(amcHome, "commands"), 0o700); }
  });

  it("comes after its signed row, and so does taking it back: without the row nothing is copied and nothing is moved", async () => {
    madeUpHome(home);
    const which = named("letters", "standup", "tickets"), before = stateOf(amcHome);
    recording = false;
    await expect(copy("claude-code", which)).rejects.toThrow("no row can be written");
    expect(stateOf(amcHome)).toEqual(before);
    recording = true;
    const { data } = await copy("claude-code", which), copied = stateOf(amcHome);
    expect(data.brought).toBe(3);
    recording = false;
    await expect(send("POST", "/undo", { undo: data.undo })).rejects.toThrow("no row can be written");
    expect(stateOf(amcHome)).toEqual(copied);
    expect(rows().map(row => row.auditType)).toEqual(["BRING_APPLIED"]);
  });

  it("is refused where AMC only reads, when the sign-in ended, and when an agent started AMC", async () => {
    madeUpHome(home);
    writable = false;
    const items = [(await found()).find(named("letters"))!.id], preview = await send("POST", "/preview", { from: "claude-code", items }), apply = () => send("POST", "/apply", { from: "claude-code", items, digest: preview.data.digest });
    const reading = await apply();
    expect([preview.status, reading.status, reading.code, reading.error?.endsWith("Nothing was copied.")]).toEqual([200, 403, "READ_ONLY", true]);
    writable = true; signedIn = false;
    expect((await apply()).status).toBe(0); // the check itself has answered
    signedIn = true; vi.stubEnv("CLAUDECODE", "1");
    const agent = await apply();
    expect([agent.status, agent.code, agent.error?.endsWith("Nothing was copied.")]).toEqual([403, "AGENT_REFUSED", true]);
    expect([existsSync(join(amcHome, "skills")), rows()]).toEqual([false, []]);
  });
});

describe("taking a copy back", () => {
  it("keeps a skill signed since it was copied", async () => {
    madeUpHome(home);
    const { data } = await copy("claude-code", named("letters"));
    putFiles(amcHome, { "skills/letters/SKILL.sig.json": "{}" });
    expect((await send("POST", "/undo", { undo: data.undo })).data).toMatchObject({
      takenBack: 0, left: [{ name: "letters", why: "It changed after AMC copied it." }]
    });
    expect(existsSync(join(amcHome, "skills/letters/SKILL.sig.json"))).toBe(true);
  });

  it("refreshes open pages after a skill arrives and after it leaves", async () => {
    madeUpHome(home);
    const seen: boolean[] = [];
    const stop = followHouse(workspace, type => {
      if (type === "SKILLS_CHANGED") seen.push(existsSync(join(amcHome, "skills/letters/SKILL.md")));
    });
    try {
      const { data } = await copy("claude-code", named("letters"));
      expect(seen.at(-1)).toBe(true);
      await send("POST", "/undo", { undo: data.undo });
      expect(seen.at(-1)).toBe(false);
    } finally { stop(); }
  });

  it("takes out what this copy added and nothing else, and destroys nothing", async () => {
    madeUpHome(home);
    putFiles(amcHome, { "skills/mine/SKILL.md": "---\nname: mine\ndescription: Mine.\n---\nOne.\n" });
    const mine = stateOf(join(amcHome, "skills", "mine")), before = stateOf(home), wasThere = cards(), { data } = await copy("claude-code", named("letters", "git:undo", "tickets"));
    const back = await send("POST", "/undo", { undo: data.undo }), kept = join(amcHome, "state", "bring", data.undo);
    expect([back.status, back.data]).toEqual([200, { takenBack: 3, of: 3, left: [], kept }]);
    expect([cards(), stateOf(join(amcHome, "skills", "mine")), stateOf(home), listScopedMcpConfigs(workspace, scopedMcpDirs(workspace)).entries]).toEqual([wasThere, mine, before, []]);
    expect([join("skills", "letters", "SKILL.md"), join("commands", "git", "undo.md"), join("mcp", "tickets.json")].map(path => existsSync(join(kept, path)))).toEqual([true, true, true]);
    expect(rows().map(row => row.auditType)).toEqual(["BRING_APPLIED", "BRING_UNDONE"]);
    expect(rows()[1]).toMatchObject({ user: "u-asha", from: "claude-code", undo: data.undo, things: 3, digest: rows()[0]!.digest });
    const again = await send("POST", "/undo", { undo: data.undo });
    expect([again.status, again.code, again.error]).toEqual([404, "BRING_UNKNOWN", "AMC does not know this copy, or took it back already. Nothing was changed."]);
    expect((await copy("claude-code", named("letters"))).data).toMatchObject({ brought: 1, left: [] });
  }, 60_000);

  it("leaves what a person changed, accepted or removed since, and says so", async () => {
    madeUpHome(home);
    putFiles(home, { ".claude/commands/later.md": "Later.\n" });
    const { data } = await copy("claude-code", named("letters", "standup", "later", "tickets", "git:undo"));
    acceptSkillForTest(workspace, join(amcHome, "skills", "letters"));
    appendFileSync(join(amcHome, "commands", "standup.md"), "And today.\n");
    rmSync(join(amcHome, "commands", "later.md"));
    appendFileSync(join(amcHome, "mcp", "tickets.json"), "\n");
    const { data: back } = await send("POST", "/undo", { undo: data.undo });
    expect(back).toMatchObject({ takenBack: 1, of: 5, left: [{ name: "letters", why: "It was accepted since. Remove it under Skills." }, { name: "later", why: "It is not there any more." },
      { name: "standup", why: "It changed after AMC copied it." }, { name: "tickets", why: "It changed after AMC copied it." }] });
    expect([existsSync(join(amcHome, "skills", "letters")), existsSync(join(amcHome, "commands", "git", "undo.md"))]).toEqual([true, false]);
  }, 60_000);

  it("knows only its own copies, and takes nothing back where AMC only reads", async () => {
    putFiles(amcHome, { "state/skill-trust.txt": "x" });
    for (const undo of ["", "nothing", "../skill-trust", "0".repeat(32), "../../outside"]) expect((await send("POST", "/undo", { undo })).code, undo).toBe("BRING_UNKNOWN");
    putFiles(amcHome, { [`state/bring/${"1".repeat(32)}.json`]: JSON.stringify({ v: 1, at: new Date().toISOString(), from: "codex", added: [{ name: "x", rel: "state/skill-trust.txt", digest: "0".repeat(64) }] }) });
    expect((await send("POST", "/undo", { undo: "1".repeat(32) })).code).toBe("BRING_UNREADABLE");
    writable = false;
    const refused = await send("POST", "/undo", { undo: "0".repeat(32) });
    expect([refused.code, refused.error?.endsWith("Nothing was changed.")]).toEqual(["READ_ONLY", true]);
    expect(rows()).toEqual([]);
  });
});

describe("a pasted answer", () => {
  it("names the character limit even for a body beyond the JSON limit", async () => {
    const long = await send("POST", "/pasted", { text: "a".repeat(1_100_000) });
    expect([long.code, long.error]).toEqual(["PASTED_TOO_LONG", expect.stringContaining("200,000")]);
  });

  it("comes back as lines, and AMC keeps nothing of it", async () => {
    const before = stateOf(base), { status, data, text } = await send("POST", "/pasted", { text: `**How I like answers**\n- Short, please.\n- My key is ${madeUpKeys.shaped}\n` });
    expect([status, data]).toEqual([200, { lines: [{ kind: "answers", text: "Short, please.", tooLong: false, holds: [], unsure: false }, { kind: "answers", text: null, tooLong: false, holds: ["a key or a password"], unsure: false }], leftOut: [] }]);
    expect([stateOf(base), rows(), (text + log.join("\n")).includes(madeUpKeys.shaped)]).toEqual([before, [], false]);
    const long = await send("POST", "/pasted", { text: "a ".repeat(100_001) });
    expect([long.status, long.code]).toEqual([400, "PASTED_TOO_LONG"]);
  });
});
