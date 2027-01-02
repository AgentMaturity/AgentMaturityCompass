import { execFile } from "node:child_process";
import { cpSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { captureRawConfigPairForAsync } from "../src/config/configSignaturePair.js";
import { agentRulesPath, readAgentRules } from "../src/governor/agentRules.js";
import { agentRulesChecks } from "../src/doctor/agentRulesCheck.js";
import { runDoctorRules } from "../src/doctor/doctorRules.js";
import { saveAgentRules, type AgentRulesWish } from "../src/governor/agentRulesSave.js";
import { newestSignedRow } from "../src/governor/newestSignedRow.js";
import { appendOpsAuditEvent } from "../src/ops/audit.js";
import * as highWater from "../src/keys/highWater.js";
import * as savedRows from "../src/governor/newestSignedRow.js";
import { recordPathIdentity } from "../src/session/ledgerHeadAnchor.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { acceptHeadAsPerson } from "./helpers/acceptHeadAsPerson.js";

/** The stricter rules of one agent: a file an owner signs. Whatever else stands there refuses the agent, until an owner saves again. */
const dirs: string[] = [];
beforeAll(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID()); });
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const workspace = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-agent-rules-"))); dirs.push(dir);
  initWorkspace({ workspacePath: dir, startingRules: true });
  for (const folder of [".amc/agents/letter-writer", "letters/old", "bills"]) mkdirSync(join(dir, folder), { recursive: true });
  return dir;
};
const NOTHING: Omit<AgentRulesWish, "agentId"> = { actions: {}, dailyLimits: {}, folder: null };
const save = (dir: string, wish: Partial<AgentRulesWish>, expected: string | null): Promise<string> =>
  saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, wish: { agentId: "letter-writer", ...NOTHING, ...wish }, expected });
const conflict = async (saving: Promise<unknown>): Promise<unknown> => saving.then(() => "saved", (error: { code?: string; message: string }) => [error.code, error.message]);

describe("the file with the rules of one agent", () => {
  it("nothing was ever saved: the rules of the workspace hold alone", () => {
    expect(readAgentRules(workspace(), "letter-writer")).toEqual({ state: "none", digest: null });
  });

  it("an owner saves it, and capital letters or spaces in the name lead to the same rules", async () => {
    const dir = workspace();
    const digest = await save(dir, { agentId: "Letter Writer", actions: { WRITE_HIGH: "NEVER", READ_ONLY: "ASK_FIRST" }, dailyLimits: { WRITE_LOW: 3 }, folder: "letters/" }, null);
    for (const name of ["letter-writer", "Letter-Writer", " LETTER WRITER "]) {
      expect(readAgentRules(dir, name), name).toEqual({ state: "signed", digest, rules: { schemaVersion: 1, agentId: "letter-writer", savedBy: "owner-1",
        actions: { READ_ONLY: "ASK_FIRST", WRITE_HIGH: "NEVER" }, dailyLimits: { WRITE_LOW: 3 }, folder: "letters" } });
    }
    expect(readAgentRules(dir, "default")).toEqual({ state: "none", digest: null });
    expect(sha256Hex(readFileSync(agentRulesPath(dir, "letter-writer")))).toBe(digest);
    expect(newestSignedRow(dir, "AGENT_RULES_SAVED", "letter-writer")?.meta_json).toContain(digest);
  });

  it("two owners save at the same moment: one of them hears that the rules changed", async () => {
    const dir = workspace();
    const both = await Promise.all([conflict(save(dir, { actions: { WRITE_LOW: "NEVER" } }, null)), conflict(save(dir, { actions: { WRITE_LOW: "ASK_FIRST" } }, null))]);
    expect(both.filter((answer) => answer === "saved")).toHaveLength(1);
    expect(both.filter((answer) => answer !== "saved")).toEqual([["RULES_CHANGED", "The rules changed while you read this. Look at them again."]]);
  });

  const old = (dir: string) => { const path = agentRulesPath(dir, "letter-writer"); return { path, copy: join(dir, "kept.yaml") }; };
  const keep = (from: string, to: string): void => { copyFileSync(from, to); copyFileSync(`${from}.sig`, `${to}.sig`); };
  const DAMAGE: Readonly<Record<string, (dir: string) => Promise<void> | void>> = {
    "one letter was changed after signing": (dir) => { const { path } = old(dir); writeFileSync(path, readFileSync(path, "utf8").replace("NEVER", "never")); },
    "the signature is gone": (dir) => rmSync(`${old(dir).path}.sig`),
    "the file is gone": (dir) => rmSync(old(dir).path),
    "the file and its signature are gone": (dir) => { const { path } = old(dir); rmSync(path); rmSync(`${path}.sig`); },
    "an older version was put back, with its good signature": async (dir) => {
      const { path, copy } = old(dir); keep(path, copy);
      await save(dir, { actions: { WRITE_HIGH: "NEVER", WRITE_LOW: "NEVER" } }, readAgentRules(dir, "letter-writer").digest);
      keep(copy, path);
    },
    "the rules of another agent stand under its name": async (dir) => {
      const { path } = old(dir), other = agentRulesPath(dir, "default");
      await save(dir, { agentId: "default" }, null);
      keep(other, path);
      appendOpsAuditEvent({ workspace: dir, auditType: "AGENT_RULES_SAVED", agentId: "letter-writer", subjectId: sha256Hex(readFileSync(path)) });
    },
    "a save stopped after the file and before the signed row": async (dir) => {
      const { path } = old(dir), next = { ...YAML.parse(readFileSync(path, "utf8")) as object, actions: {} };
      (await captureRawConfigPairForAsync(dir, path, Buffer.from(YAML.stringify(next))).prepare()).publish();
    },
    "a link stands there instead of the file": (dir) => { const { path, copy } = old(dir); renameSync(path, copy); symlinkSync(copy, path); },
    "a link stands there instead of the signature": (dir) => { const { path, copy } = old(dir); renameSync(`${path}.sig`, copy); symlinkSync(copy, `${path}.sig`); },
  };
  it.each(Object.entries(DAMAGE))("%s: the agent is refused with the reason, and saving the rules again helps", async (_what, damage) => {
    const dir = workspace();
    await save(dir, { actions: { WRITE_HIGH: "NEVER" } }, null);
    await damage(dir);
    const now = readAgentRules(dir, "letter-writer");
    expect(now).toMatchObject({ state: "refused", reason: expect.stringMatching(/^AMC could not check the rules of this agent: .+\. An owner has to save them again\.$/) });
    expect(readAgentRules(dir, "bookkeeper"), "nobody else is touched").toEqual({ state: "none", digest: null });
    await save(dir, { actions: { WRITE_HIGH: "ASK_FIRST" } }, now.digest);
    expect(readAgentRules(dir, "letter-writer")).toMatchObject({ state: "signed", rules: { actions: { WRITE_HIGH: "ASK_FIRST" } } });
  });

  it("amc doctor names the agent for which nothing runs, its file and what to do", async () => {
    const dir = workspace(), about = async () => (await runDoctorRules(dir)).checks.filter((check) => check.id.startsWith("agent-rules"));
    expect(await about()).toEqual([]);
    await save(dir, { actions: { WRITE_HIGH: "NEVER" } }, null);
    expect(await about()).toEqual([{ id: "agent-rules", status: "PASS", message: "Rules of single agents: signed for letter-writer" }]);
    const { path } = old(dir);
    writeFileSync(path, readFileSync(path, "utf8").replace("NEVER", "ASK_FIRST"));
    rmSync(join(dir, ".amc", "agents", "letter-writer"), { recursive: true });
    expect(await about()).toEqual([{ id: "agent-rules-letter-writer", status: "FAIL", fixHint: expect.stringContaining("choose Save the rules"),
      message: "Nothing runs for letter-writer. AMC could not check the rules of this agent: the file was changed after an owner signed it. An owner has to save them again. (.amc/agent-rules/letter-writer.yaml)" }]);
  });

  it("amc doctor says once what stops several agents for the same reason", () => {
    const dir = workspace(), path = highWater.highWaterPath(), bytes = readFileSync(path);
    try {
      writeFileSync(path, "{");
      const checks = agentRulesChecks(dir);
      expect(checks).toHaveLength(1);
      expect(checks[0]).toMatchObject({ status: "FAIL", message: expect.stringMatching(/^Nothing runs for default, letter-writer\. .+not readable/) });
    } finally { writeFileSync(path, bytes); }
  });

  it("amc doctor goes on when the folder of the rules or of the agents is none", () => {
    const dir = workspace(), rules = join(dir, ".amc", "agent-rules"), agents = join(dir, ".amc", "agents");
    for (const folder of [rules, agents]) { rmSync(folder, { recursive: true, force: true }); writeFileSync(folder, "not a folder"); }
    expect(agentRulesChecks(dir).map(({ id, status }) => [id, status])).toEqual([["agent-folders", "FAIL"], ["agent-rules-default", "FAIL"]]);
  });

  it("refuses an unreadable machine record even for an agent with no file", () => {
    const dir = workspace(), path = highWater.highWaterPath(), bytes = readFileSync(path);
    try {
      writeFileSync(path, "{");
      expect(readAgentRules(dir, "bookkeeper")).toMatchObject({ state: "refused", reason: expect.stringContaining("not readable") });
    } finally { writeFileSync(path, bytes); }
  });

  it("requires acceptance when this folder has a different identity", async () => {
    const dir = workspace();
    await save(dir, {}, null);
    expect(recordPathIdentity(dir, sha256Hex("different workspace"))).toBe(true);
    expect(readAgentRules(dir, "bookkeeper")).toMatchObject({ state: "refused", reason: expect.stringContaining("not complete") });
  });

  it("compares a moved backup with the record at its original path", async () => {
    const dir = workspace(), backup = realpathSync(mkdtempSync(join(tmpdir(), "amc-moved-")));
    dirs.push(backup);
    const first = await save(dir, {}, null);
    closeAllSqlitePools();
    cpSync(join(dir, ".amc"), join(backup, ".amc"), { recursive: true });
    await save(dir, { actions: { READ_ONLY: "NEVER" } }, first);
    closeAllSqlitePools();
    renameSync(dir, dir + "-moved");
    dirs.push(dir + "-moved");
    expect(readAgentRules(backup, "letter-writer")).toMatchObject({ state: "refused", digest: first });
  });

  it("an owner can change the rules at the new path after accepting a move", async () => {
    const dir = workspace(), moved = dir + "-moved", first = await save(dir, {}, null);
    closeAllSqlitePools();
    renameSync(dir, moved);
    dirs.push(moved);
    await expect(save(moved, {}, first)).rejects.toThrow("amc session accept-head");
    await acceptHeadAsPerson(moved, "I moved the folder");
    const digest = await save(moved, { actions: { READ_ONLY: "NEVER" } }, first);
    expect(readAgentRules(moved, "letter-writer")).toMatchObject({ state: "signed", digest });
  }, 60_000);

  it("checks the file against the machine record even when the final row still matches", async () => {
    const dir = workspace(), { path, copy } = old(dir);
    const first = await save(dir, {}, null);
    keep(path, copy);
    const earlier = newestSignedRow(dir, "AGENT_RULES_SAVED", "letter-writer");
    expect(earlier).not.toBeNull();
    await save(dir, { actions: { READ_ONLY: "NEVER" } }, first);
    appendOpsAuditEvent({ workspace: dir, auditType: "NOTE", payload: {} });
    // Model a store returning the earlier, valid signed row for this agent while its tail is unchanged.
    vi.spyOn(savedRows, "newestSignedRow").mockReturnValue(earlier);
    keep(copy, path);
    expect(readAgentRules(dir, "letter-writer")).toMatchObject({ state: "refused", digest: first });
  });

  it("reports SAVE_STOPPED if a save cannot advance the machine record", async () => {
    const dir = workspace(), original = highWater.recordHighWater;
    const first = await save(dir, {}, null);
    vi.spyOn(highWater, "recordHighWater").mockImplementation((key, ...args) => key.startsWith("agent-rules:") ? false : original(key, ...args));
    await expect(save(dir, { actions: { READ_ONLY: "NEVER" } }, first)).rejects.toMatchObject({ code: "SAVE_STOPPED" });
    expect(readAgentRules(dir, "letter-writer").state).toBe("refused");
  });

  it.each(["missing", "not readable"] as const)("the store of the signed records is %s: nobody can say what an owner saved, so every agent is refused, and a save does not make a new store", async (what) => {
    const dir = workspace(), amc = join(dir, ".amc"), reason = `AMC cannot check the rules of this agent. Its store is ${what}. Run amc verify all to see what is wrong.`;
    const digest = await save(dir, { actions: { WRITE_HIGH: "NEVER" } }, null);
    for (const file of readdirSync(amc).filter((name) => name.startsWith("evidence.sqlite"))) rmSync(join(amc, file));
    if (what === "not readable") writeFileSync(join(amc, "evidence.sqlite"), "this is no database, and it is long enough to look like one ".repeat(20));
    expect(readAgentRules(dir, "letter-writer")).toEqual({ state: "refused", digest, reason });
    expect(readAgentRules(dir, "bookkeeper"), "an agent that may never have had rules").toEqual({ state: "refused", digest: null, reason });
    rmSync(join(amc, "agent-rules"), { recursive: true });
    expect(readAgentRules(dir, "letter-writer"), "its file is gone too").toEqual({ state: "refused", digest: null, reason });
    expect(await conflict(save(dir, {}, null))).toEqual(["RULES_NOT_TRUSTED", "AMC could not check the rules of this workspace, so it changed nothing."]);
    expect(readAgentRules(dir, "bookkeeper")).toMatchObject({ state: "refused", reason });
  });

  it("an older copy of the store stands in its place: every agent is refused, also when the copy grows, until a person accepts it", async () => {
    const dir = workspace(), amc = join(dir, ".amc"), kept = join(dir, "kept");
    const reason = 'AMC cannot check the rules of this agent. Its store is not complete. Run amc verify all to see what is wrong. If you restored the store on purpose or accepted a repair, run amc session accept-head --reason "<why>" yourself in a terminal with the vault passphrase or an owner sign-in.';
    const copyStore = (from: string, to: string): void => { for (const name of readdirSync(from).filter((one) => one.startsWith("evidence.sqlite"))) copyFileSync(join(from, name), join(to, name)); };
    const loose = await save(dir, { actions: { WRITE_HIGH: "ASK_FIRST" } }, null);
    mkdirSync(kept); copyStore(amc, kept); keep(agentRulesPath(dir, "letter-writer"), join(kept, "rules.yaml"));
    await save(dir, { actions: { WRITE_HIGH: "NEVER" } }, loose);
    copyStore(kept, amc); keep(join(kept, "rules.yaml"), agentRulesPath(dir, "letter-writer"));
    expect(readAgentRules(dir, "letter-writer"), "with the looser rules of that time").toEqual({ state: "refused", digest: loose, reason });
    expect(readAgentRules(dir, "bookkeeper"), "an agent that may never have had rules").toEqual({ state: "refused", digest: null, reason });
    for (let i = 0; i < 4; i += 1) appendOpsAuditEvent({ workspace: dir, auditType: "NOTE", payload: { i } });
    expect(readAgentRules(dir, "letter-writer"), "the copy is longer now than the store was").toEqual({ state: "refused", digest: loose, reason });
    expect(await conflict(save(dir, {}, loose))).toEqual(["RULES_NOT_TRUSTED", expect.stringContaining('amc session accept-head --reason "<why>"')]);
    await acceptHeadAsPerson(dir, "I put an older copy back");
    expect(readAgentRules(dir, "letter-writer")).toMatchObject({ state: "refused", digest: loose });
    await save(dir, { actions: { WRITE_HIGH: "NEVER" } }, loose);
    expect(readAgentRules(dir, "letter-writer").state).toBe("signed");
    expect(readAgentRules(dir, "bookkeeper")).toEqual({ state: "none", digest: null });
  }, 60_000);

  /** Runs code in another process, as after a new start of AMC. `amc(path)` loads a part of it, `dir` is the workspace. */
  const elsewhere = (dir: string, code: string): Promise<unknown> => promisify(execFile)(process.execPath, ["--input-type=module", "-e",
    `const dir = ${JSON.stringify(dir)}, amc = (path) => import(${JSON.stringify(`${pathToFileURL(resolve("dist")).href}/`)} + path);\n${code}`]);
  const writeRows = (dir: string, rows: number): Promise<unknown> => elsewhere(dir,
    `const { appendOpsAuditEvent } = await amc("ops/audit.js"); for (let i = 0; i < ${rows}; i += 1) appendOpsAuditEvent({ workspace: dir, auditType: "NOTE", payload: { i } });`);

  it("the store grows while AMC looks at it: that is no fault", async () => {
    const dir = workspace(), digest = await save(dir, { actions: { WRITE_HIGH: "NEVER" } }, null);
    let writing = true, looks = 0;
    const done = writeRows(dir, 150).finally(() => { writing = false; });
    while (writing) { expect(readAgentRules(dir, "letter-writer"), `look ${looks}`).toMatchObject({ state: "signed", digest }); looks += 1; await setImmediate(); }
    await done;
    expect(looks).toBeGreaterThan(20);
  }, 60_000);

  it("a new store stands in the place of the old one: a person accepts it, and an owner saves the rules again", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-agent-rules-"))); dirs.push(dir);
    // This process remembers the stores that it opened, so it first meets the workspace when the new store is there.
    await elsewhere(dir, `(await amc("workspace.js")).initWorkspace({ workspacePath: dir, startingRules: true });
      (await import("node:fs")).mkdirSync(dir + "/.amc/agents/letter-writer", { recursive: true });
      await (await amc("governor/agentRulesSave.js")).saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, expected: null,
        wish: { agentId: "letter-writer", actions: { WRITE_HIGH: "NEVER" }, dailyLimits: {}, folder: null } });`);
    const digest = sha256Hex(readFileSync(agentRulesPath(dir, "letter-writer")));
    for (const name of readdirSync(join(dir, ".amc")).filter((one) => one.startsWith("evidence.sqlite"))) rmSync(join(dir, ".amc", name));
    await writeRows(dir, 1);
    expect(readAgentRules(dir, "letter-writer")).toMatchObject({ state: "refused", digest, reason: 'AMC cannot check the rules of this agent. Its store is not complete. Run amc verify all to see what is wrong. If you restored the store on purpose or accepted a repair, run amc session accept-head --reason "<why>" yourself in a terminal with the vault passphrase or an owner sign-in.' });
    await acceptHeadAsPerson(dir, "the old store was damaged");
    expect(readAgentRules(dir, "letter-writer")).toMatchObject({ state: "refused", digest, reason: "AMC could not check the rules of this agent: the file is not the one an owner saved last. An owner has to save them again." });
    const again = await save(dir, { actions: { WRITE_HIGH: "NEVER" } }, digest);
    expect(readAgentRules(dir, "letter-writer")).toMatchObject({ state: "signed", digest: again });
  }, 60_000);

  it("a folder that nobody set up has no store and no rules of an agent, and that is no fault", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-agent-rules-"))); dirs.push(dir);
    expect(readAgentRules(dir, "letter-writer")).toEqual({ state: "none", digest: null });
    mkdirSync(join(dir, ".amc"));
    expect(readAgentRules(dir, "letter-writer")).toEqual({ state: "none", digest: null });
  });

  it("a name that is no name is refused, never read as an agent without rules", () => {
    expect(readAgentRules(workspace(), " / ")).toMatchObject({ state: "refused" });
  });

  it("taking everything out again leaves an empty signed file, not a missing one", async () => {
    const dir = workspace(), first = await save(dir, { actions: { WRITE_LOW: "NEVER" } }, null);
    await save(dir, {}, first);
    expect(readAgentRules(dir, "letter-writer")).toMatchObject({ state: "signed", rules: { actions: {}, dailyLimits: {}, folder: null } });
  });
});

describe("what an owner cannot save", () => {
  it("a higher daily limit than the workspace has, for each kind it limits", async () => {
    const dir = workspace();
    expect(await conflict(save(dir, { dailyLimits: { WRITE_LOW: 1_001 } }, null))).toEqual(["LOOSER_THAN_HOUSE", "The house allows 1000 a day. An agent can only have fewer."]);
    expect(await conflict(save(dir, { dailyLimits: { FINANCIAL: 1 } }, null))).toEqual(["LOOSER_THAN_HOUSE", "The house allows none of these a day, so there is nothing to lower."]);
    expect(await conflict(save(dir, { dailyLimits: { WRITE_LOW: 1_000, WRITE_HIGH: 300 } }, null))).toBe("saved");
  });

  it("a folder that is no folder inside this workspace", async () => {
    const dir = workspace();
    symlinkSync(join(dir, "bills"), join(dir, "link"));
    writeFileSync(join(dir, "note.txt"), "a file");
    for (const folder of ["..", "../elsewhere", tmpdir(), ".", dir, ".amc", ".amc/agents", "missing", "note.txt", "link", "letters/../.."]) {
      expect(await conflict(save(dir, { folder }, null)), folder).toEqual(["FOLDER_OUTSIDE", "Choose a folder inside this workspace."]);
    }
    expect(readAgentRules(dir, "letter-writer"), "nothing was written").toEqual({ state: "none", digest: null });
  });

  it("rules for an agent that is not here, or over rules of the workspace that nobody can check", async () => {
    const dir = workspace();
    expect(await conflict(save(dir, { agentId: "leter-writer" }, null))).toEqual(["AGENT_NOT_FOUND", "There is no agent with this name here."]);
    const policy = join(dir, ".amc", "action-policy.yaml");
    writeFileSync(policy, `${readFileSync(policy, "utf8")}# changed\n`);
    expect(await conflict(save(dir, {}, null))).toEqual(["RULES_NOT_TRUSTED", "AMC could not check the rules of this workspace, so it changed nothing."]);
  });

  it("anything while AMC runs without signing, or once the owner is signed out", async () => {
    const dir = workspace();
    vi.stubEnv("AMC_NO_SIGN", "1");
    try { expect(await conflict(save(dir, {}, null))).toEqual(["RULES_NOT_TRUSTED", "AMC runs without signing here, so it changed nothing."]); }
    finally { vi.stubEnv("AMC_NO_SIGN", ""); }
    let checks = 0;
    const leaving = saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => { if (++checks > 1) throw new Error("signed out"); }, wish: { agentId: "letter-writer", ...NOTHING }, expected: null });
    expect(await conflict(leaving)).toEqual([undefined, "signed out"]);
    expect(readAgentRules(dir, "letter-writer")).toEqual({ state: "none", digest: null });
  });
});
