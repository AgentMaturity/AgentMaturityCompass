import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { handleComplianceRoute } from "../src/api/complianceRouter.js";
import { addUser, createSession, initUsersConfig } from "../src/auth/authApi.js";
import { budgetsPath } from "../src/budgets/budgets.js";
import { agentRulesPath, readAgentRules } from "../src/governor/agentRules.js";
import { openLedger } from "../src/ledger/ledger.js";
import { nativeCsrfTokenForSession, NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import type { ActionClass } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { callRoute } from "./helpers/routeCall.js";

/** An owner reads and writes the stricter rules of one agent. The file itself is tested in tests/agentRules.test.ts. */
const ROUTE = "/api/v1/policy/agent-rules";
const dirs: string[] = [];
beforeAll(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID()); });
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const workspace = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-agent-rules-route-"))); dirs.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated", startingRules: true });
  for (const folder of [".amc/agents/letter-writer", "letters"]) mkdirSync(join(dir, folder), { recursive: true });
  return dir;
};
interface Position { readonly outcome: string; readonly aDay: number | null; readonly sentence: string }
interface View { readonly agentId: string; readonly state: string; readonly digest: string | null; readonly actions: object; readonly dailyLimits: object; readonly folder: string | null;
  readonly savedBy: string | null; readonly sentence: string; readonly kinds: readonly { readonly actionClass: ActionClass; readonly house: Position; readonly agent: Position }[] }
interface Answer { readonly status: number; readonly code?: string; readonly error?: string; readonly data?: View }
const call = async (dir: string, method: "GET" | "POST", url: string, body?: unknown): Promise<Answer> => {
  const answer = await callRoute((path, verb, req, res, where) => handleComplianceRoute(path, verb, req, res, where, () => true, "owner-1"), dir, method, url, body as Record<string, unknown>);
  return { status: answer.status, ...(answer.json as object) } as Answer;
};
const read = (dir: string, agentId = "letter-writer"): Promise<Answer> => call(dir, "GET", `${ROUTE}?agentId=${encodeURIComponent(agentId)}`);
const EMPTY = { agentId: "letter-writer", actions: {}, dailyLimits: {}, folder: null, expected: null };
const save = (dir: string, wish: object): Promise<Answer> => call(dir, "POST", ROUTE, { ...EMPTY, ...wish });
const refused = ({ status, code, error }: Answer) => [status, code, error];
const row = ({ data }: Answer, kind: ActionClass) => data!.kinds.find(({ actionClass }) => actionClass === kind)!;
const NONE = "This agent has no rules of its own. The rules of this workspace hold.";

describe("the rules of one agent beside those of the workspace", () => {
  it("nothing was saved: both columns say the same, and it writes nothing", async () => {
    const dir = workspace(), answer = await read(dir);
    expect(answer).toMatchObject({ status: 200, data: { agentId: "letter-writer", state: "none", digest: null, actions: {}, dailyLimits: {}, folder: null, savedBy: null, sentence: NONE } });
    expect(answer.data!.kinds.map(({ house, agent }) => [house, agent].map((one) => JSON.stringify(one))).every(([house, agent]) => house === agent)).toBe(true);
    expect(row(answer, "WRITE_LOW").house).toEqual({ outcome: "asks a person", aDay: 1_000, sentence: "It asks first. One person says yes, then it runs." });
    expect(row(answer, "READ_ONLY").house).toMatchObject({ outcome: "runs", aDay: 500 });
    expect((await call(dir, "GET", ROUTE)).data?.agentId, "without a name").toBe("default");
    expect(readAgentRules(dir, "letter-writer")).toEqual({ state: "none", digest: null });
  });

  it("saves, answers with what holds now, and takes everything out again", async () => {
    const dir = workspace();
    const saved = await save(dir, { agentId: "Letter Writer", actions: { WRITE_HIGH: "NEVER", READ_ONLY: "ASK_FIRST" }, dailyLimits: { WRITE_LOW: 3 }, folder: "./letters/" });
    expect(saved).toMatchObject({ status: 201, data: { agentId: "letter-writer", state: "signed", digest: expect.stringMatching(/^[a-f0-9]{64}$/), savedBy: "owner-1",
      actions: { WRITE_HIGH: "NEVER", READ_ONLY: "ASK_FIRST" }, dailyLimits: { WRITE_LOW: 3 }, folder: "letters", sentence: "This agent has stricter rules of its own." } });
    expect(row(saved, "WRITE_LOW")).toEqual({ actionClass: "WRITE_LOW", house: { outcome: "asks a person", aDay: 1_000, sentence: "It asks first. One person says yes, then it runs." },
      agent: { outcome: "asks a person", aDay: 3, sentence: "It asks first. One person says yes, then it runs. Only files in the folder letters." } });
    expect(row(saved, "READ_ONLY")).toMatchObject({ house: { outcome: "runs" }, agent: { outcome: "asks a person", aDay: 500 } });
    expect(row(saved, "WRITE_HIGH")).toMatchObject({ house: { outcome: "asks a person" }, agent: { outcome: "blocked", sentence: "It does not run. The rules of this agent say never. No tool of this kind is switched on here." } });
    expect(await read(dir, "LETTER-WRITER")).toEqual({ ...saved, status: 200 });
    expect((await read(dir, "default")).data!.state, "another agent").toBe("none");

    const empty = await save(dir, { expected: saved.data!.digest });
    expect(empty).toMatchObject({ status: 201, data: { state: "signed", actions: {}, dailyLimits: {}, folder: null, sentence: NONE } });
    expect(empty.data!.kinds.every(({ house, agent }) => JSON.stringify(house) === JSON.stringify(agent))).toBe(true);
  });

  it("a file that AMC cannot check: it says so, shows what an owner saved last, and a new save heals it", async () => {
    const dir = workspace(), wish = { actions: { WRITE_LOW: "NEVER" }, dailyLimits: { WRITE_HIGH: 1 }, folder: "letters" };
    await save(dir, wish);
    writeFileSync(agentRulesPath(dir, "letter-writer"), "schemaVersion: 1\nagentId: letter-writer\nsavedBy: somebody\nactions: {}\ndailyLimits: {}\nfolder: null\n");
    const why = "Nothing runs for this agent. AMC could not check the rules of this agent: the file was changed after an owner signed it. An owner has to save them again.";
    const damaged = await read(dir);
    expect(damaged).toMatchObject({ status: 200, data: { state: "refused", ...wish, savedBy: "owner-1", sentence: why } });
    expect(new Set(damaged.data!.kinds.map(({ agent }) => agent.outcome))).toEqual(new Set(["blocked"]));
    expect(refused(await save(dir, wish)), "the owner has to have seen it").toEqual([409, "RULES_CHANGED", "The rules changed while you read this. Look at them again."]);
    expect(await save(dir, { ...wish, expected: damaged.data!.digest })).toMatchObject({ status: 201, data: { state: "signed", ...wish } });

    const ledger = openLedger(dir);
    try {
      for (const { name } of ledger.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]) ledger.db.exec(`DROP TRIGGER "${name}"`);
      expect(ledger.db.prepare("UPDATE evidence_events SET writer_sig = 'x' WHERE json_extract(meta_json, '$.auditType') = 'AGENT_RULES_SAVED'").run().changes).toBe(2);
    } finally { ledger.close(); }
    expect(refused(await read(dir)), "damaged records").toEqual([409, undefined, "AMC could not read the rules of this agent. Run amc verify all to see what is wrong."]);
    const seen = sha256Hex(readFileSync(agentRulesPath(dir, "letter-writer")));
    expect(refused(await save(dir, { ...wish, expected: seen })), "it is saved, so AMC does not say that nothing changed")
      .toEqual([409, undefined, "AMC saved the rules of this agent, but it could not read them again. Run amc verify all to see what is wrong."]);
  });

  it("a file that no owner saved: AMC does not pretend that there are no rules", async () => {
    const dir = workspace(), path = agentRulesPath(dir, "letter-writer");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "by hand\n");
    expect(await read(dir)).toMatchObject({ status: 200, data: { state: "refused", digest: sha256Hex("by hand\n"), actions: {}, dailyLimits: {}, folder: null, savedBy: null,
      sentence: "Nothing runs for this agent. AMC could not check the rules of this agent: the file has no signature. An owner has to save them again. AMC has no readable record of what an owner saved." } });
    expect(await save(dir, { expected: sha256Hex("by hand\n") })).toMatchObject({ status: 201, data: { state: "signed", sentence: NONE } });
  });

  it("refuses what is looser, what is no rule, and what somebody else changed in between", async () => {
    const dir = workspace(), before = await read(dir);
    expect(refused(await save(dir, { dailyLimits: { WRITE_LOW: 1_001 } }))).toEqual([400, "LOOSER_THAN_HOUSE", "The house allows 1000 a day. An agent can only have fewer."]);
    expect(refused(await save(dir, { dailyLimits: { FINANCIAL: 1 } }))).toEqual([400, "LOOSER_THAN_HOUSE", "The house allows none of these a day, so there is nothing to lower."]);
    for (const folder of ["../elsewhere", "/", ".", ".amc", "no-such-folder", "~"]) expect(refused(await save(dir, { folder })), folder).toEqual([400, "FOLDER_OUTSIDE", "Choose a folder inside this workspace."]);
    for (const agentId of ["nobody", " ", "//"]) expect(refused(await save(dir, { agentId })), agentId).toEqual([404, "AGENT_NOT_FOUND", "There is no agent with this name here."]);
    for (const agentId of ["nobody", " ", "//"]) expect(refused(await read(dir, agentId)), agentId).toEqual([404, "AGENT_NOT_FOUND", "There is no agent with this name here."]);
    for (const wrong of [{ actions: { WRITE_LOW: "ON_ITS_OWN" } }, { actions: { WRITE_LOW: "ALLOW" } }, { actions: { EVERYTHING: "NEVER" } }, { dailyLimits: { WRITE_LOW: 0 } }, { dailyLimits: { WRITE_LOW: 1.5 } },
      { dailyLimits: { READ_ONLY: 3 } }, { folder: 7 }, { folder: undefined }, { expected: "abc" }, { expected: undefined }, { savedBy: "somebody" }, { agentId: "" }]) {
      expect((await save(dir, wrong)).status, JSON.stringify(wrong)).toBe(400);
    }
    expect((await call(dir, "POST", `${ROUTE}?agentId=default`, EMPTY)).status, "a name in the address and another in the body").toBe(400);
    expect(await read(dir), "nothing was written").toEqual(before);

    const both = await Promise.all([save(dir, { actions: { WRITE_LOW: "NEVER" } }), save(dir, { actions: { WRITE_LOW: "ASK_FIRST" } })]);
    expect(both.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(refused(both.find(({ status }) => status === 409)!)).toEqual([409, "RULES_CHANGED", "The rules changed while you read this. Look at them again."]);
  });

  it("says why it saved nothing: a vault that is locked, and rules of the workspace that nobody can check", async () => {
    const dir = workspace(), passphrase = process.env.AMC_VAULT_PASSPHRASE;
    delete process.env.AMC_VAULT_PASSPHRASE;
    lockVault(dir);
    try { expect(refused(await save(dir, { actions: { WRITE_LOW: "NEVER" } }))).toEqual([423, "VAULT_LOCKED", "The vault is locked. Unlock it, then try again."]); }
    finally { process.env.AMC_VAULT_PASSPHRASE = passphrase; }
    expect((await read(dir)).data!.state).toBe("none");
    appendFileSync(budgetsPath(dir), "# changed\n");
    expect(refused(await save(dir, { actions: { WRITE_LOW: "NEVER" } }))).toEqual([409, "RULES_NOT_TRUSTED", "AMC could not check the rules of this workspace, so it changed nothing."]);
  });
});

it("everybody who works here may read it, and only a signed-in owner may write it", async () => {
  const dir = workspace(), admin = randomUUID(), password = randomUUID();
  const ana = initUsersConfig({ workspace: dir, username: "ana", password }).owner;
  const others = (["AUDITOR", "APPROVER", "OPERATOR", "VIEWER"] as const).map((role) => addUser({ workspace: dir, username: role.toLowerCase(), password, roles: [role] }));
  const api = await startStudioApiServer({ workspace: dir, host: "127.0.0.1", port: 0, token: admin });
  const send = async (headers: Record<string, string>, body?: object): Promise<Answer> => {
    const response = await fetch(`${api.url}${ROUTE}${body === undefined ? "?agentId=letter-writer" : ""}`, { method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, ...(text.startsWith("{") ? JSON.parse(text) as object : {}) } as Answer;
  };
  const as = (user: typeof ana, extra: Record<string, string> = {}): Record<string, string> => {
    const session = createSession({ workspace: dir, user });
    return { origin: api.url, cookie: `amc_session=${session.token}`, [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE, [NATIVE_CSRF_HEADER]: nativeCsrfTokenForSession(session.payload), ...extra };
  };
  const wish = { ...EMPTY, actions: { WRITE_LOW: "NEVER" } };
  try {
    for (const user of [ana, ...others]) expect(await send(as(user)), user.username).toMatchObject({ status: 200, data: { state: "none" } });
    expect((await send({})).status).toBe(401);
    for (const user of others) expect((await send(as(user), wish)).status, user.username).toBe(403);
    expect((await send({ "x-amc-admin-token": admin }, wish)).status, "the admin token names no person").toBe(403);
    expect((await send({}, wish)).status).toBe(401);
    expect((await send(as(ana, { origin: "https://other.invalid" }), wish)).status).toBe(403);
    expect((await send(as(ana, { [NATIVE_CSRF_HEADER]: "0".repeat(64) }), wish)).status).toBe(403);
    expect(readAgentRules(dir, "letter-writer").state).toBe("none");
    expect(await send(as(ana), wish)).toMatchObject({ status: 201, data: { state: "signed", savedBy: ana.userId } });
    expect(readAgentRules(dir, "letter-writer")).toMatchObject({ state: "signed", rules: { actions: { WRITE_LOW: "NEVER" }, savedBy: ana.userId } });
  } finally { await api.close(); }
}, 240_000);
