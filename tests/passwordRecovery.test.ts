/**
 * The way back for an owner who forgot the password, in a real workspace: a spare code of the linked phone, typed at a
 * terminal, sets a new password. The codes come from the linking while the test runs. None is written down here.
 */
import { createHash, createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { addUser, authenticateUser, initUsersConfig, listUsers, publicUsersMutationRecord, revokeUser, usersConfigPath, usersConfigSigPath, verifyUsersConfigSignature } from "../src/auth/authApi.js";
import { verifyHumanActionLog } from "../src/auth/humanLog.js";
import { beginEnrollment, factorGeneration, LinkedPhoneMissingError, ownerFactorPath, spareCode, type FactorAccount } from "../src/auth/ownerFactor.js";
import { acceptOwnerLink, issueOwnerLink } from "../src/auth/ownerLink.js";
import { provePasswordOwner } from "../src/auth/ownerProof.js";
import { setPasswordWithSpareCode } from "../src/auth/passwordRecovery.js";
import { recoveryWords as words } from "../src/auth/passwordRecoveryWords.js";
import { authenticatorCode } from "../src/auth/totp.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { setMode } from "../src/mode/mode.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const fault = vi.hoisted(() => ({ save: null as null | "before" | "after-code" | "half", record: null as null | string }));
vi.mock("../src/auth/signedListFiles.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/auth/signedListFiles.js")>();
  const replaceSignedList: typeof real.replaceSignedList = (paths, next, lastStep) => {
    if (fault.save === null) return real.replaceSignedList(paths, next, lastStep);
    if (fault.save !== "before") lastStep?.();
    if (fault.save === "half") writeFileSync(paths.list, next.list);
    throw new Error("ENOSPC: no space left on device");
  };
  return { ...real, replaceSignedList };
});
vi.mock("../src/studio/studioAudit.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/studio/studioAudit.js")>();
  const writeStudioAuditEventAsync: typeof real.writeStudioAuditEventAsync = (params, ...rest) =>
    fault.record !== null && params.payload.stage === fault.record ? Promise.reject(new Error("attempt to write a readonly database"))
      : real.writeStudioAuditEventAsync(params, ...rest);
  return { ...real, writeStudioAuditEventAsync };
});

const OLD = "ada-old-pass-12345", NEW = "ada-new-pass-67890", recoveryMissing = words.damagedCodes("ada");
const roots: string[] = [], servers: { close: () => Promise<void> }[] = [];
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: Date.now() }); });
afterEach(async () => {
  fault.save = null; fault.record = null;
  for (const server of servers.splice(0)) await server.close();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});
const later = (seconds: number): void => { vi.setSystemTime(Date.now() + seconds * 1000); };

function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-way-back-")));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace: root, username: "ada", password: OLD });
  return root;
}
/** What the sign-in page does when a phone is linked. */
function linkPhone(root: string, username = "ada") {
  const { userId } = listUsers(root).find(user => user.username === username)!;
  const account: FactorAccount = { kind: "workspace", root, userId, username };
  const { view, confirm } = beginEnrollment(account);
  confirm(authenticatorCode(view.manualKey, Date.now() - 30_000));
  return { account, codes: view.recoveryCodes as [string, string, string, ...string[]], digits: () => authenticatorCode(view.manualKey, Date.now()) };
}
/** Somebody at the terminal. `asked` holds every question AMC put. */
function person(typed: { code?: string; yes?: boolean; env?: NodeJS.ProcessEnv; tty?: boolean } = {}) {
  const asked: string[] = [];
  return { asked, env: typed.env ?? {}, stdin: { isTTY: typed.tty ?? true },
    ask: async (question: string) => { asked.push(question); return typed.code ?? "not a code"; },
    confirm: async (question: string) => { asked.push(question); return typed.yes ?? false; } };
}
const reset = (root: string, at = person(), username = "ada", password = NEW) =>
  setPasswordWithSpareCode({ workspace: root, username, newPassword: async () => password }, at);
const signsIn = (root: string, password: string, username = "ada"): boolean => authenticateUser({ workspace: root, username, password }).ok;
const list = (root: string): string[] => [usersConfigPath(root), usersConfigSigPath(root)].map(path => readFileSync(path, "utf8"));

type Entry = { type: string; payload: Record<string, unknown> };
function log(root: string, type: string): Record<string, unknown>[] {
  const file = join(root, ".amc", "studio", "audit", "human.log");
  return !existsSync(file) ? [] : readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line) as Entry).filter(entry => entry.type === type).map(entry => entry.payload);
}
const steps = (root: string): string[] => log(root, "HUMAN_PASSWORD_RESET").map(({ stage, reason }) => reason === undefined ? String(stage) : `${String(stage)}: ${String(reason)}`);
function rows(root: string, sql: string): unknown[] {
  const db = new Database(join(root, ".amc", "evidence.sqlite"), { readonly: true });
  try { return db.prepare(sql).all(); } finally { db.close(); }
}
const sessions = (root: string): number => rows(root, "SELECT session_id FROM sessions").length;
function files(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
}
/** Every file of the workspace that holds this code in any of the forms a person types. */
function holding(root: string, code: string): string[] {
  const plain = code.replaceAll("-", ""), forms = [code, plain, code.replaceAll("-", " ")].flatMap(form => [form, form.toLowerCase()]);
  return files(root).filter(path => { const text = readFileSync(path, "latin1"); return forms.some(form => text.includes(form)); });
}
const digest = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");
const keys = (root: string): string[] => files(join(root, ".amc")).filter(path => path.endsWith("vault.amcvault") || path.endsWith(".pub")).sort().map(path => `${path} ${digest(path)}`);
async function checksOut(root: string): Promise<void> {
  expect(verifyUsersConfigSignature(root).valid).toBe(true);
  expect(verifyHumanActionLog(root)).toMatchObject({ ok: true });
  later(120); // A session that was begun and never finished shows after a minute.
  expect(await verifyLedgerIntegrity(root)).toMatchObject({ ok: true });
}

describe("back in with a spare code", () => {
  test("forget, type one code and a new password, sign in: old sign-ins end, the phone, the role and the keys stay, and every record checks", async () => {
    const root = workspace(), phone = linkPhone(root);
    const api = await startStudioApiServer({ workspace: root, host: "127.0.0.1", port: 0, token: "way-back-admin-token" });
    servers.push(api);
    const signIn = (password: string) => fetch(`${api.url}/auth/login`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "ada", password, oneTimeCode: phone.digits() }) });
    const me = (cookie: string) => fetch(`${api.url}/auth/me`, { headers: { cookie } });
    const first = await signIn(OLD), cookie = first.headers.get("set-cookie")!.split(";", 1)[0]!;
    expect([first.status, (await me(cookie)).status]).toEqual([200, 200]);
    const before = { linked: factorGeneration(phone.account), roles: listUsers(root)[0]!.roles, keys: keys(root) };
    expect(before.keys.length).toBeGreaterThan(1);

    const at = person({ code: ` ${phone.codes[0].toLowerCase().replaceAll("-", " ")} ` });
    expect(await reset(root, at, "Ada")).toEqual({ username: "ada", codesLeft: 7, phoneWorks: true });
    expect(at.asked).toEqual([words.question("ada")]);

    expect((await me(cookie)).status).toBe(401);
    later(30);
    expect((await signIn(OLD)).status).toBe(401);
    expect((await signIn(NEW)).status).toBe(200);
    expect({ linked: factorGeneration(phone.account), roles: listUsers(root)[0]!.roles, keys: keys(root) }).toEqual(before);
    expect(steps(root)).toEqual(["asked", "code-accepted"]);
    expect(log(root, "HUMAN_USER_CHANGE").at(-1)).toMatchObject({ action: "password", username: "ada", actor: { kind: "spare-code", codesLeft: 7 } });
    expect(rows(root, "SELECT id FROM evidence_events WHERE meta_json LIKE '%\"auditType\":\"PASSWORD_RESET\"%'")).toHaveLength(2);
    for (const code of phone.codes) expect(holding(root, code)).toEqual([]);
    await checksOut(root);
  });

  test("a wrong code, a used one and the code of another person change nothing, and each try is on record", async () => {
    const root = workspace(), phone = linkPhone(root);
    addUser({ workspace: root, username: "bob", password: OLD, roles: ["OWNER"] });
    const bob = linkPhone(root, "bob");
    await reset(root, person({ code: phone.codes[0] }));
    const before = list(root);
    for (const code of ["not a code", phone.codes[0], bob.codes[0]]) await expect(reset(root, person({ code }))).rejects.toThrow(words.wrong("ada"));
    expect(list(root)).toEqual(before);
    expect(steps(root).slice(2)).toEqual(Array.from({ length: 3 }, () => ["asked", "refused: code wrong"]).flat());
    expect(holding(root, bob.codes[0])).toEqual([]);
    expect(await reset(root, person({ code: phone.codes[1] }))).toMatchObject({ codesLeft: 6 });
  });

  test("ten wrong codes close the way for a quarter of an hour, also for a right code and after a restart", async () => {
    const root = workspace(), phone = linkPhone(root);
    for (let i = 0; i < 10; i++) {
      if (i === 5) {
        await expect(reset(root, person({ code: phone.codes[0] }))).rejects.toThrow(words.paused("ada"));
        later(61);
      }
      await expect(reset(root)).rejects.toThrow(words.wrong("ada"));
    }
    later(61);
    // Nothing is kept in the process: each run opens the counters on disk again, as a new terminal does.
    const late = person({ code: phone.codes[0] });
    for (let i = 0; i < 2; i++) await expect(reset(root, late)).rejects.toThrow("Too many wrong tries. AMC takes the next one in 13 minutes.");
    expect(late.asked).toEqual([]);
    expect(steps(root).filter(step => step === "refused: too many wrong tries")).toHaveLength(1);
    later(15 * 60);
    expect(await reset(root, late)).toMatchObject({ codesLeft: 7 });
    expect(signsIn(root, NEW)).toBe(true);
  });

  test("two terminals with one code: one wins, the other saves nothing and says that the code is gone", async () => {
    const root = workspace(), phone = linkPhone(root), code = phone.codes[0];
    const passwords = ["first-new-pass-123", "second-new-pass-123"];
    const both = await Promise.allSettled(passwords.map(password => reset(root, person({ code }), "ada", password)));
    expect(both.map(one => one.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = both.findIndex(one => one.status === "rejected"), { reason } = both[lost] as PromiseRejectedResult;
    expect((reason as Error).message).toBe("The accounts changed while AMC was saving. This run saved nothing. That code is used up. Run the command again with another code.");
    expect(passwords.map(password => signsIn(root, password))).toEqual(passwords.map((_, index) => index !== lost));
    expect(spareCode(phone.account, phone.codes[1], false)).toMatchObject({ left: 6 });
    await checksOut(root);
  });
});

describe("who and where", () => {
  test("a damaged list, a person who is switched off, one without codes and an unknown name", async () => {
    const root = workspace(), phone = linkPhone(root);
    addUser({ workspace: root, username: "bob", password: OLD, roles: ["OWNER"] });
    addUser({ workspace: root, username: "eve", password: OLD, roles: ["APPROVER"] });
    const bob = linkPhone(root, "bob"), at = person({ code: bob.codes[0] });
    revokeUser({ workspace: root, username: "bob" });
    await expect(reset(root, at, "bob")).rejects.toThrow(words.switchedOff("bob"));
    await expect(reset(root, at, "eve")).rejects.toThrow(words.noCodes("eve"));
    await expect(reset(root, at, "nobody")).rejects.toThrow(words.noSuchAccount);
    await expect(reset(root, at, phone.codes[0])).rejects.toThrow(words.codeOnCommandLine);
    expect(holding(root, phone.codes[0])).toEqual([]);
    expect(JSON.stringify(log(root, "HUMAN_PASSWORD_RESET"))).not.toContain("nobody");
    writeFileSync(ownerFactorPath(phone.account), readFileSync(ownerFactorPath(phone.account), "utf8").replace('"recovering":false', '"recovering":true'));
    await expect(reset(root, at)).rejects.toThrow(words.damagedCodes("ada"));
    writeFileSync(usersConfigPath(root), `${readFileSync(usersConfigPath(root), "utf8")}# changed\n`);
    const damaged = list(root);
    await expect(reset(root, at)).rejects.toThrow(words.damagedList);
    expect(list(root)).toEqual(damaged);
    expect(at.asked).toEqual([]);
    expect(steps(root)).toEqual(["refused: switched off", "refused: no spare codes", "refused: no such account", "refused: no such account",
      "refused: file of the codes damaged", "refused: list of accounts damaged"]);
  });

  test("only a person at a terminal of this computer account, outside amc shell, with the vault open", async () => {
    const root = workspace(), phone = linkPhone(root), code = phone.codes[0], before = list(root);
    const tries: [ReturnType<typeof person>, string][] = [
      [person({ code, tty: false }), "stdin is not a terminal"], [person({ code, env: { CLAUDECODE: "1" } }), "this shell carries the agent marker CLAUDECODE"],
      [person({ code, env: { AMC_REPL: "1" } }), words.shell]];
    for (const [at, why] of tries) await expect(reset(root, at)).rejects.toThrow(why);
    setMode(root, "agent");
    const agent = person({ code });
    await expect(reset(root, agent)).rejects.toThrow("this workspace is in agent mode");
    setMode(root, "owner");
    const elsewhere = person({ code }), mine = process.getuid?.();
    if (mine !== undefined) {
      vi.spyOn(process, "getuid").mockReturnValue(mine + 1);
      await expect(reset(root, elsewhere)).rejects.toThrow(words.otherAccount);
      vi.restoreAllMocks();
    }
    const recorded = steps(root).length;
    expect(recorded).toBe(mine === undefined ? 4 : 5);
    lockVault(root); vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    const closed = person({ code });
    await expect(reset(root, closed)).rejects.toThrow(words.vault);
    vi.unstubAllEnvs();
    const empty = realpathSync(mkdtempSync(join(tmpdir(), "amc-way-back-empty-"))); roots.push(empty);
    await expect(reset(empty, closed)).rejects.toThrow(words.noWorkspace);
    expect(readdirSync(empty)).toEqual([]);
    for (const at of [...tries.map(([one]) => one), agent, elsewhere, closed]) expect(at.asked).toEqual([]);
    expect(list(root)).toEqual(before);
    expect(await reset(root, person({ code }))).toMatchObject({ codesLeft: 7 });
  });

  test("without a record there is no question: unsigned mode, and a ledger that takes nothing", async () => {
    const root = workspace(), phone = linkPhone(root), code = phone.codes[0], at = person({ code });
    const before = { sessions: sessions(root), list: list(root) };
    vi.stubEnv("AMC_NO_SIGN", "1");
    await expect(reset(root, at)).rejects.toThrow(words.unsigned);
    vi.unstubAllEnvs();
    fault.record = "asked";
    await expect(reset(root, at)).rejects.toThrow(words.notWritten);
    expect(at.asked).toEqual([]);
    fault.record = "code-accepted";
    await expect(reset(root, at)).rejects.toThrow(words.notWritten);
    fault.record = null;
    expect({ sessions: sessions(root) - 1, list: list(root) }).toEqual(before); // One "asked".
    expect(spareCode(phone.account, code, false)).toMatchObject({ left: 7 });
    await checksOut(root);
  });
});

describe("a code in the wrong field", () => {
  test("typed as the name on the sign-in page it stays out of every file, and the name of a real account does not", async () => {
    const root = workspace(), phone = linkPhone(root), form = "0123456789abcdef0123456789abcdef";
    addUser({ workspace: root, username: form, password: OLD, roles: ["VIEWER"] });
    const api = await startStudioApiServer({ workspace: root, host: "127.0.0.1", port: 0, token: "way-back-admin-token" });
    servers.push(api);
    for (const username of [phone.codes[0], phone.codes[0].replaceAll("-", "").toLowerCase(), form]) {
      const answer = await fetch(`${api.url}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password: "not it" }) });
      expect(answer.status).toBe(401);
    }
    const hidden = "a name with the form of a recovery code";
    expect(log(root, "HUMAN_LOGIN_FAILED").map(entry => entry.username)).toEqual([hidden, hidden, form]);
    expect(holding(root, phone.codes[0])).toEqual([]);
  });
});

describe("one code is not both parts of a sign-in", () => {
  test("after a reset nobody links another phone by taking the file away, on any of the ways to a first phone", async () => {
    const root = workspace(), phone = linkPhone(root), token = "way-back-admin-token", file = ownerFactorPath(phone.account), kept = readFileSync(file);
    const api = await startStudioApiServer({ workspace: root, host: "127.0.0.1", port: 0, token });
    servers.push(api);
    await reset(root, person({ code: phone.codes[0] }));
    const after = readFileSync(file);
    rmSync(file);
    const words = new LinkedPhoneMissingError("ada").message;
    expect(() => issueOwnerLink(phone.account)).toThrow(words);
    // A link file written by hand: its form is no secret.
    const links = join(root, ".amc", "studio", "operator-links"), digest = (text: string) => createHash("sha256").update(text).digest("hex");
    mkdirSync(links, { recursive: true, mode: 0o700 });
    writeFileSync(join(links, `${digest(JSON.stringify(["workspace", phone.account.userId, "ada"]))}.json`),
      JSON.stringify({ digest: digest("written by hand"), issued: Date.now() }), { mode: 0o600 });
    expect(() => acceptOwnerLink(phone.account, "written by hand")).toThrow(words);
    await expect(provePasswordOwner(root, listUsers(root)[0]!, async () => "000000")).rejects.toThrow(words);
    // The page, with the code of the hand-written file, and the way of the Mac app, which needs no code for a first phone.
    const deviceProof = createHmac("sha256", token).update(JSON.stringify(["amc-device-enrollment/v1", "ada", NEW])).digest("hex");
    for (const more of [{}, { ownerSetup: "written by hand" }, { deviceProof }, { oneTimeCode: phone.digits() }]) {
      const answer = await fetch(`${api.url}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "ada", password: NEW, ...more }) });
      expect([answer.status, await answer.json(), answer.headers.get("set-cookie")]).toEqual([409, { error: words }, null]);
    }
    expect(log(root, "HUMAN_LOGIN_FAILED").map(entry => entry.reason)).toEqual(Array.from({ length: 4 }, () => "the file about the linked phone is missing"));
    await expect(reset(root, person({ code: phone.codes[1] }))).rejects.toThrow(recoveryMissing);
    writeFileSync(file, after, { mode: 0o600 });
    const back = await fetch(`${api.url}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "ada", password: NEW, oneTimeCode: phone.digits() }) });
    expect(back.status).toBe(200);
    // A backup of the file brings the used code back. The documents say so.
    writeFileSync(file, kept, { mode: 0o600 });
    expect(spareCode(phone.account, phone.codes[0], false)).toMatchObject({ left: 7 });
  });

  test("the note stays inside the signed list, and an account that never used a spare code links its first phone as before", () => {
    const root = workspace(), { userId } = listUsers(root)[0]!, account: FactorAccount = { kind: "workspace", root, userId, username: "ada" };
    linkPhone(root);
    rmSync(ownerFactorPath(account));
    expect(acceptOwnerLink(account, issueOwnerLink(account))).toBe(true);
    expect(publicUsersMutationRecord({ ...listUsers(root)[0]!, phoneLinked: true })).not.toHaveProperty("phoneLinked");
  });
});

describe("when it does not go through", () => {
  test("the words say whether the password is saved and whether the code still works", async () => {
    const root = workspace(), phone = linkPhone(root), at = person({ code: phone.codes[0] }), before = list(root);
    const save = "AMC could not save the new password. This run saved nothing.";
    fault.save = "before";
    await expect(reset(root, at)).rejects.toThrow(`${save} The code still works. Check the free disk space, then run the command again.`);
    fault.save = null;
    await expect(reset(root, at, "ada", "ada")).rejects.toThrow("password must be at least 12 characters. Nothing changed, and the code still works. Run the command again.");
    await expect(setPasswordWithSpareCode({ workspace: root, username: "ada", newPassword: () => Promise.reject(new Error("no match")) }, at)).rejects.toThrow(words.noPassword);
    expect(spareCode(phone.account, phone.codes[0], false)).toMatchObject({ left: 7 });
    fault.save = "after-code";
    await expect(reset(root, at)).rejects.toThrow(`${save} That code is used up. Check the free disk space, then run the command again with another code.`);
    expect(list(root)).toEqual(before);
    expect(signsIn(root, OLD)).toBe(true);
    fault.save = "half";
    await expect(reset(root, person({ code: phone.codes[1] }))).rejects.toThrow(`That code is used up. ${words.damagedList}`);
    expect(steps(root).filter(step => step.startsWith("not-saved"))).toEqual(["not-saved: not saved", "not-saved: not saved", "not-saved: no new password",
      "not-saved: not saved", "not-saved: list of accounts damaged"]);
  });

  test("the last code, or a phone that is off: AMC says what follows, and only a yes goes on", async () => {
    const root = workspace(), phone = linkPhone(root), codes = [...phone.codes];
    for (const code of codes.splice(0, 6)) spareCode(phone.account, code, true);
    beginEnrollment(phone.account, codes.pop()); // Somebody began to link another phone. One code is left, and no phone works.
    const code = codes[0]!, no = person({ code, yes: false }), before = list(root);
    await expect(reset(root, no)).rejects.toThrow(words.stopped);
    expect(no.asked).toEqual([words.question("ada"), words.beforeLast({ username: "ada", codesLeft: 0, phoneWorks: false })]);
    await expect(reset(root, { ...no, confirm: () => Promise.reject(new Error("closed with Ctrl-C")) })).rejects.toThrow(words.stopped);
    expect(list(root)).toEqual(before);
    expect(await reset(root, person({ code, yes: true }))).toEqual({ username: "ada", codesLeft: 0, phoneWorks: false });
    expect(steps(root)).toEqual([...["asked", "code-accepted", "not-saved: stopped by the person"], ...["asked", "code-accepted", "not-saved: stopped by the person"],
      "asked", "code-accepted"]);
  });

  test("the last words fit what is left", () => {
    const say = (codesLeft: number, phoneWorks: boolean): string => words.done({ username: "ada", codesLeft, phoneWorks }).join(" ");
    expect(say(7, true)).toContain("That spare code is used up; 7 are left. Sign in as usual. AMC still asks for the code from your authenticator.");
    expect(say(7, true)).not.toContain("eight new codes");
    expect(say(2, true)).toContain("To get eight new codes,");
    expect(say(0, true)).toContain("Without that phone nobody can sign in as ada any more");
    expect(say(3, false)).toContain("No phone is linked at the moment.");
    expect(say(0, false)).toContain("nobody can sign in as ada now. Make another owner: amc user add --username <new name> --role OWNER, then amc user protect <new name>.");
    expect(words.beforeLast({ username: "ada", codesLeft: 1, phoneWorks: true })).toBeNull();
    expect(words.beforeLast({ username: "ada", codesLeft: 1, phoneWorks: false })).toContain("One is left.");
  });
});
