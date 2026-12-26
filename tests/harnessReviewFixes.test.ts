import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { loadNativeCommandHooks, trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { recheckHarnessRecord, recordHarnessRecord } from "../src/harness/harnessEvidence.js";
import { composeToolsetHarness } from "../src/harness/toolsetHarness.js";
import { cachedByWalk, statWalk } from "../src/harness/harnessRead.js";
import { harnessRowsOf } from "../src/harness/harnessRows.js";
import { readWorkspaceHarness } from "../src/harness/harnessWorkspace.js";
import type { ManagedState } from "../src/managed/managedPolicy.js";
import { folderContentVerdict } from "../src/security/workspaceTrust.js";
import { composeToolsetSkills } from "../src/agent/toolsetSkills.js";
import { workspaceSkillRoots } from "../src/skills/skillTurn.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { initWorkspace } from "../src/workspace.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";
import { acceptSkillForTest, homeSkillForTest } from "./helpers/homeSkill.js";

const floor = vi.hoisted(() => ({ state: { state: "none" } as unknown }));
vi.mock("../src/managed/managedPolicy.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/managed/managedPolicy.js")>(),
  loadManagedState: () => floor.state
}));

/** Absolute: the host utility, not a package binary (Node has no mkfifo API). */
const mkfifo = (path: string): void => { if (spawnSync("/usr/bin/mkfifo", [path]).status !== 0) throw new Error("mkfifo failed"); };
const dirs: string[] = [];
afterEach(() => { floor.state = { state: "none" }; vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const temp = (name: string): string => { const dir = realpathSync(mkdtempSync(join(tmpdir(), name))); dirs.push(dir); return dir; };
function folder(trust = true): { dir: string; home: string } {
  const dir = temp("amc-harness-fix-"), home = temp("amc-harness-fix-home-");
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CLAUDE_HOME", join(home, "claude"));
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  if (trust) trustFolderForTest(dir);
  return { dir, home };
}
const builtins = ["init", "review", "security-review", "simplify"];
const builtinSkills = builtins.map(name => expect.objectContaining({ name, scope: "amc", tier: "builtin" }));
const read = (dir: string, sources = {}) => readWorkspaceHarness(dir, "default", sources).workspace;
const activeFloor = (extensions: object): ManagedState => ({ state: "active", envelopeSha256: "e".repeat(64), signerKeyIds: ["k"], path: "/x",
  policy: { policyId: "org", sequence: 1, issuedAt: "2026-11-01T00:00:00Z", floor: { extensions } } } as unknown as ManagedState);

/** Runs readWorkspaceHarness in a child process, so a read that blocks fails the test instead of hanging it. */
function readInChild(dir: string, home: string): { status: number | null; parts: Record<string, unknown> } {
  const script = `import("./src/harness/harnessWorkspace.ts").then(m => console.log(JSON.stringify(m.readWorkspaceHarness(${JSON.stringify(dir)}, "default").workspace)))`;
  const out = spawnSync(process.execPath, ["--import", "tsx", "-e", script], { encoding: "utf8", timeout: 30_000, cwd: process.cwd(),
    env: { ...process.env, AMC_HOME: home, AMC_CLAUDE_HOME: join(home, "claude") } });
  return { status: out.status, parts: out.status === 0 ? JSON.parse(out.stdout.trim().split("\n").at(-1)!) : {} };
}

describe("harness record review fixes (HP-35)", () => {
  it("H1: a named pipe, a link out of the folder or an oversize file at a path the record reads never blocks; that part says why", () => {
    const { dir, home } = folder();
    const outside = temp("amc-harness-outside-");
    writeFileSync(join(outside, "big.yaml"), "a: 1\n");
    for (const rel of [".amc/approval-policy.yaml", ".amc/budgets.yaml", "AGENTS.md", ".amc/hooks.json"]) { rmSync(join(dir, rel), { force: true }); mkfifo(join(dir, rel)); }
    mkdirSync(join(dir, ".amc", "mcp"), { recursive: true });
    mkfifo(join(dir, ".amc", "mcp", "web.json"));
    rmSync(join(dir, ".amc", "action-policy.yaml"));
    symlinkSync(join(outside, "big.yaml"), join(dir, ".amc", "action-policy.yaml"));
    const started = Date.now();
    const { status, parts } = readInChild(dir, home);
    expect(status).toBe(0);
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(parts).toMatchObject({ approvalPolicy: { unreadable: "not-regular-file" }, budgets: { unreadable: "not-regular-file" },
      actionPolicy: { unreadable: "link-not-followed" }, hooks: { active: false }, instructionFiles: [], mcpServers: [] });
    rmSync(join(dir, ".amc", "budgets.yaml"));
    writeFileSync(join(dir, ".amc", "budgets.yaml"), "x".repeat(2 * 1024 * 1024));
    expect(read(dir).budgets).toEqual({ unreadable: "too-large" });
  });

  it("H2: the record reads the session's credentials home: its skill and sub-agent definition are listed and change the digest", () => {
    const { dir } = folder();
    const creds = temp("amc-harness-creds-");
    mkdirSync(join(creds, "skills", "credskill"), { recursive: true });
    writeFileSync(join(creds, "skills", "credskill", "SKILL.md"), "---\nname: credskill\ndescription: d\n---\nbody\n");
    const without = read(dir, { amcHome: creds });
    mkdirSync(join(creds, "agents"), { recursive: true });
    writeFileSync(join(creds, "agents", "helper.md"), "---\nname: helper\ndescription: helps\n---\nHelp.\n");
    const withDefinition = read(dir, { amcHome: creds });
    expect((withDefinition.skills as { name: string }[]).map(skill => skill.name)).toContain("credskill");
    expect(read(dir).skills).toEqual(builtinSkills);
    expect(withDefinition.subagents).not.toEqual(without.subagents);
  });

  it("reads AMC's own home like a run that names none: its accepted skills count, in an untrusted folder too, its sub-agent files do not", () => {
    const { dir, home } = folder();
    const before = read(dir);
    acceptSkillForTest(dir, homeSkillForTest("weekly", "List what was done."));
    mkdirSync(join(home, "agents"), { recursive: true });
    writeFileSync(join(home, "agents", "helper.md"), "---\nname: helper\ndescription: helps\n---\nHelp.\n");
    const untrusted = temp("amc-harness-untrusted-"); // the same person, a folder nobody trusted
    initWorkspace({ workspacePath: untrusted, agentId: "default", trustBoundaryMode: "isolated" });
    for (const one of [read(dir), read(dir, { skillRoots: workspaceSkillRoots(dir) }), read(untrusted)]) {
      expect(one.skills).toEqual([...builtinSkills, expect.objectContaining({ name: "weekly", tier: "reviewed" })]);
      expect(one.subagents).toEqual(before.subagents);
    }
    expect(read(dir, { amcHome: home }).subagents).not.toEqual(before.subagents);
  });

  it("M3/L7: hooks and MCP servers follow the organisation floor's switches; an untrusted folder's project servers are not counted", () => {
    const { dir, home } = folder();
    mkdirSync(join(dir, ".amc", "hooks"), { recursive: true });
    writeFileSync(join(dir, ".amc", "hooks", "check.js"), "// x\n");
    writeFileSync(join(dir, ".amc", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "fs.write", hooks: [{ type: "command", command: `${process.execPath} .amc/hooks/check.js` }] }] } }));
    const load = loadNativeCommandHooks(dir);
    if (load.status !== "untrusted") throw new Error(`fixture hooks are ${load.status}`);
    trustNativeCommandHooks(dir, load.mark);
    const server = (id: string) => JSON.stringify({ schemaVersion: 1, server: { id, command: process.execPath, args: ["-e", "0"] } });
    mkdirSync(join(dir, ".amc", "mcp"), { recursive: true });
    writeFileSync(join(dir, ".amc", "mcp", "proj.json"), server("proj"));
    mkdirSync(join(home, "mcp"), { recursive: true });
    writeFileSync(join(home, "mcp", "mine.json"), server("mine"), { mode: 0o600 });
    expect(read(dir)).toMatchObject({ hooks: { active: true } });
    expect(read(dir).mcpServers).toEqual(expect.arrayContaining([expect.objectContaining({ scope: "project", id: "proj" }), expect.objectContaining({ scope: "user", id: "mine" })]));
    floor.state = activeFloor({ workspaceCommandHooks: false, workspaceMcpServers: false });
    expect(read(dir)).toMatchObject({ hooks: { active: false, status: "turned-off-by-floor" }, mcpServers: [] });
    floor.state = { state: "none" };
    const untrusted = folder(false);
    mkdirSync(join(untrusted.dir, ".amc", "mcp"), { recursive: true });
    writeFileSync(join(untrusted.dir, ".amc", "mcp", "proj.json"), server("proj"));
    expect(read(untrusted.dir).mcpServers).toEqual([]);
  });

  it("M5: an over-long import path makes that part unreadable and leaves every other part", () => {
    const { dir } = folder();
    const deep = Array.from({ length: 6 }, (_, i) => `${i}${"d".repeat(99)}`).join("/");
    mkdirSync(join(dir, deep), { recursive: true });
    writeFileSync(join(dir, deep, "rules.md"), "rules\n");
    writeFileSync(join(dir, "AGENTS.md"), `@${deep}/rules.md\n`);
    const parts = read(dir);
    expect(parts.instructionFiles).toEqual({ unreadable: "path-too-long" });
    expect(parts.toolsConfig).toMatchObject({ signed: true });
  });

  it("M6/L2: an absent approval policy equals the default file AMC writes; line endings and key order do not move a parsed policy", () => {
    const { dir } = folder();
    rmSync(join(dir, ".amc", "approval-policy.yaml"), { force: true });
    const absent = read(dir).approvalPolicy;
    initApprovalPolicy(dir);
    expect(read(dir).approvalPolicy).toEqual(absent);
    const before = read(dir).actionPolicy;
    const text = readFileSync(join(dir, ".amc", "action-policy.yaml"), "utf8");
    writeFileSync(join(dir, ".amc", "action-policy.yaml"), text.replace(/\n/g, "\r\n"));
    expect(read(dir).actionPolicy).toEqual(before);
    writeFileSync(join(dir, ".amc", "action-policy.yaml"), YAML.stringify(YAML.parse(text), { sortMapEntries: true }));
    expect(read(dir).actionPolicy).toEqual(before);
  });

  it("M7/L0: reading never records folder trust, even with AMC_TRUST_WORKSPACE=1; trust's reason is context, not identity", () => {
    const { dir } = folder(false);
    vi.stubEnv("AMC_TRUST_WORKSPACE", "1");
    for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, undefined); // as a person's shell: consent would be recorded if anything asked
    const read1 = readWorkspaceHarness(dir, "default");
    expect(read1.workspace.folderTrust).toEqual({ trusted: false });
    expect(read1.context.folderTrustReason).toBe("not-trusted");
    expect(folderContentVerdict(dir).loaded).toBe(false);
    expect(existsSync(join(dir, ".amc"))).toBe(true);
  });

  it("a same-size rewrite with its mtime put back still moves a file digest and a folder fingerprint (ctime in the stamp)", () => {
    const { dir } = folder();
    const path = join(dir, ".amc", "budgets.yaml");
    const fixed = new Date("2026-01-01T00:00:00.000Z"); // whole milliseconds, so utimes puts mtime back exactly
    writeFileSync(path, "a: 1\n");
    utimesSync(path, fixed, fixed);
    const before = read(dir).budgets;
    const walkBefore = statWalk(dir, [join(dir, ".amc", "budgets.yaml")]);
    writeFileSync(path, "a: 2\n");
    utimesSync(path, fixed, fixed);
    expect(statSync(path, { bigint: true }).mtimeNs).toBe(BigInt(fixed.getTime()) * 1_000_000n);
    expect(read(dir).budgets).not.toEqual(before);
    expect(statWalk(dir, [join(dir, ".amc", "budgets.yaml")])).not.toEqual(walkBefore);
  });

  it("M4: a toolset offers, and so the record lists, only the skills a sub-agent's definition allows", () => {
    const { dir } = folder();
    for (const name of ["alpha", "beta"]) {
      mkdirSync(join(dir, ".amc", "skills", name), { recursive: true });
      writeFileSync(join(dir, ".amc", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: d\n---\nbody\n`);
    }
    const compose = (allow?: string[]) => composeToolsetSkills({ workspace: dir, sessionId: () => "s", skillRoots: [join(dir, ".amc", "skills")], delegated: false,
      record: () => null, touched: { workspace: dir, paths: () => [] }, ...(allow === undefined ? {} : { allow }) });
    expect(compose().offered().map(skill => skill.name)).toEqual(["alpha", "beta", ...builtins]);
    const narrowed = compose(["beta"]).offered();
    expect(narrowed.map(skill => skill.name)).toEqual(["beta"]);
    expect(read(dir, { skills: narrowed }).skills).toEqual([expect.objectContaining({ name: "beta" })]);
  });

  it("M2: folder walks are capped by count and bytes, and a digest is recomputed only when the folder moved", () => {
    const dir = temp("amc-harness-walk-");
    writeFileSync(join(dir, "a"), "1");
    writeFileSync(join(dir, "b"), "22");
    expect(statWalk(dir, [dir], { files: 1, bytes: 100 })).toEqual({ capped: { files: 2, bytes: 3 } });
    const walk = statWalk(dir, [dir]);
    if (!("fingerprint" in walk)) throw new Error("not capped");
    const compute = vi.fn(() => "v");
    cachedByWalk("k", walk.fingerprint, compute);
    cachedByWalk("k", walk.fingerprint, compute);
    expect(compute).toHaveBeenCalledTimes(1);
  });
});

type Row = { event_type: string; meta_json: string; id?: string };
function fakeSession(dir: string, open: string, rows: Row[] = [{ event_type: "session/open", meta_json: open }]) {
  return { workspace: dir, sessionId: "s1", readEvents: () => rows as never, harnessRows: () => harnessRowsOf(rows as never),
    recordProjectedEvidence: (row: { meta: Record<string, unknown> }) => { rows.push({ event_type: "audit", meta_json: JSON.stringify(row.meta) }); }, rows };
}
const route = (params: Record<string, unknown>) => ({ providerId: "stub", model: "m", params });
const OPEN = JSON.stringify({ agentId: "default", compositionDigest: "c", policyDigest: "p" });

describe("harness evidence review fixes (HP-35)", () => {
  it("M3/L9: provider settings move the record; L8: an unreadable open row is a problem row, never agent default; L5: written once", () => {
    const { dir } = folder();
    const a = fakeSession(dir, OPEN), b = fakeSession(dir, OPEN);
    recordHarnessRecord(a, { route: route({ max_tokens: 64 }), sources: [] });
    recordHarnessRecord(b, { route: route({ max_tokens: 65 }), sources: [] });
    const [ra, rb] = [a.harnessRows()[0]!.record!, b.harnessRows()[0]!.record!];
    expect(ra.run!.providerParams).not.toBe(rb.run!.providerParams);
    const bad = fakeSession(dir, "{not json");
    recordHarnessRecord(bad, { route: route({}), sources: [] });
    recordHarnessRecord(bad, { route: route({}), sources: [] });
    expect(bad.harnessRows().map(row => row.problem)).toEqual(["open-row-unreadable"]);
  });

  it("M4: a step-boundary re-check writes a row with the same run part when the workspace part moved, and none otherwise", () => {
    const { dir } = folder();
    const session = fakeSession(dir, OPEN);
    const toolset = { skillRoots: [], offeredSkills: () => [], shell: { decision: "confined", optInSource: null } };
    recordHarnessRecord(session, { route: route({}), sources: [], toolset });
    recheckHarnessRecord(session, toolset);
    expect(session.harnessRows()).toHaveLength(1);
    writeFileSync(join(dir, "AGENTS.md"), "new rule\n");
    recheckHarnessRecord(session, toolset);
    const [first, second] = session.harnessRows();
    expect(second!.record!.run).toEqual(first!.record!.run);
    expect(second!.harnessDigest).not.toBe(first!.harnessDigest);
  });

  it("M4: the toolset re-check does nothing before the first record or without a writer, then follows the bound caller inputs", () => {
    const { dir } = folder();
    const session = fakeSession(dir, OPEN);
    let writer: typeof session | null = null;
    const toolset = composeToolsetHarness({ workspace: dir, sessionId: () => "s1", skillRoots: [], offered: () => [],
      shell: { decision: "confined", optInSource: null }, session: () => writer });
    toolset.recheck();
    expect(session.rows).toHaveLength(1);
    recordHarnessRecord(session, { route: route({}), sources: [], toolset });
    toolset.recheck(); // bound, but no writer handed over yet
    writer = session;
    writeFileSync(join(dir, "AGENTS.md"), "another rule\n");
    toolset.recheck();
    expect(session.harnessRows()).toHaveLength(2);
  });
});
