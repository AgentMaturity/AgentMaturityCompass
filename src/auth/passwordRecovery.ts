/**
 * The way back for an owner who forgot the password: a person at a terminal of the computer that keeps the workspace
 * types one spare code (one of the eight recovery codes of the linked phone) and chooses a new password. No route of
 * Studio takes a spare code for a password. Each step stands in the record before AMC asks the next question, and the
 * code leaves the list in the same step that saves the password. The words are in passwordRecoveryWords.ts.
 */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { SecretPrompt } from "../cli/initPassphrase.js";
import { admitLoginAttempt, createLoginThrottle, type LoginThrottle } from "../studio/loginThrottle.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";
import { unlockVault, vaultStatus } from "../vault/vault.js";
import { listVerifiedUsers, setUserPasswordAsync, UsersChangedError } from "./authApi.js";
import { factorConfigured, spareCode, type FactorAccount } from "./ownerFactor.js";
import { verifyPassword } from "./passwordHash.js";
import { hasSpareCodeForm, recoveryWords as say, type RecoveredPassword } from "./passwordRecoveryWords.js";
import { osUserName } from "./userAudit.js";
import { normalizeUsername, type UserRecord } from "./userSchema.js";

interface Terminal {
  ask: SecretPrompt;
  confirm: (question: string) => Promise<boolean>;
  env?: NodeJS.ProcessEnv;
  stdin?: { isTTY?: boolean };
}
type Stage = "asked" | "refused" | "code-accepted" | "not-saved";
type Person = Pick<UserRecord, "username" | "userId">;

/** The place where wrong codes are counted. An address from a forwarded header never holds a comma, so nobody reaches it from the network. */
const COUNTED_AS = "terminal, amc user password";

function record(workspace: string, stage: Stage, person?: Person, reason?: string): Promise<unknown> {
  return writeStudioAuditEventAsync({ workspace, auditType: "PASSWORD_RESET", severity: "HIGH", payload: {
    ...(person && { username: person.username, userId: person.userId }), way: "spare-code", stage, ...(reason && { reason }), osUser: osUserName() } });
}

/** The answer is no: it goes into the record when the vault is open, and the person reads why. */
async function refuse(workspace: string, reason: string, words: string, person?: Person, more: { stage?: Stage; cause?: unknown } = {}): Promise<never> {
  // Without a signature AMC writes no record, and an attempt to write one would leave an unfinished session behind.
  if (vaultStatus(workspace).unlocked && process.env.AMC_NO_SIGN !== "1") {
    try { await record(workspace, more.stage ?? "refused", person, reason); }
    catch (error) { process.stderr.write(`AMC: this try is not in the record: ${error instanceof Error ? error.message : String(error)}\n`); }
  }
  throw new Error(words, more.cause === undefined ? undefined : { cause: more.cause });
}

/** A person, in a terminal, on the computer and in the account that keep the workspace, with the vault open. */
async function assertPersonHere(workspace: string, io: Terminal): Promise<void> {
  const env = io.env ?? process.env;
  if (process.env.AMC_NO_SIGN === "1") throw new Error(say.unsigned);
  // Before the first refusal: a record is signed with the keys of the vault. This uses the passphrase of the environment, never a saved one.
  if (!vaultStatus(workspace).unlocked) try { unlockVault(workspace); } catch { /* A closed vault cannot sign a record. */ }
  if (env.AMC_REPL === "1") await refuse(workspace, "inside amc shell", say.shell);
  const person = interactiveOperator({ workspace, env, ...(io.stdin && { stdin: io.stdin }) });
  if (!person.ok) await (person.reason === "declined" ? refuse(workspace, "vault closed", say.vault)
    : refuse(workspace, `no person at a terminal: ${person.reason}`, say.noPerson(operatorRefusalText(person))));
  const folder = lstatSync(join(workspace, ".amc"), { throwIfNoEntry: false });
  if (!folder) throw new Error(say.noWorkspace);
  if (process.platform !== "win32" && folder.uid !== process.getuid?.()) await refuse(workspace, "another account of the computer", say.otherAccount);
  if (!vaultStatus(workspace).unlocked) throw new Error(say.vault);
}

/** The person that the name means, from the signed list, with a phone that was linked once. */
async function ownerWithCodes(workspace: string, name: string): Promise<{ person: UserRecord; account: FactorAccount }> {
  let users: UserRecord[];
  try { users = listVerifiedUsers(workspace).users; } catch { return refuse(workspace, "list of accounts damaged", say.damagedList); }
  const person = users.find(user => user.username.toLowerCase() === normalizeUsername(name).toLowerCase());
  // The typed name is neither shown nor recorded: it can be a code in the wrong place.
  if (!person) return refuse(workspace, "no such account", hasSpareCodeForm(name) ? say.codeOnCommandLine : say.noSuchAccount);
  if (person.status !== "ACTIVE") return refuse(workspace, "switched off", say.switchedOff(person.username), person);
  const account: FactorAccount = { kind: "workspace", root: workspace, userId: person.userId, username: person.username };
  let codes: boolean;
  try { codes = (person.roles.includes("OWNER") || person.secondStep === true) && factorConfigured(account); }
  catch { return refuse(workspace, "file of the codes damaged", say.damagedCodes(person.username), person); }
  return codes ? { person, account } : refuse(workspace, "no spare codes", say.noCodes(person.username), person);
}

/** The same limit as at sign-in, counted on disk under a place of its own. Then the try itself goes into the record. */
async function admit(workspace: string, person: Person, throttle: LoginThrottle): Promise<void> {
  let wait = 0;
  try {
    const admitted = await admitLoginAttempt(throttle, { username: person.username, clientIp: COUNTED_AS, addressTrusted: true,
      refuse: seconds => { wait = seconds; }, audit: () => record(workspace, "refused", person, "too many wrong tries") });
    if (admitted) { await record(workspace, "asked", person); return; }
  } catch (error) {
    if (!wait) throw new Error(say.notWritten, { cause: error });
  }
  throw new Error(say.tooMany(wait));
}

/** What stands in the signed list now, whatever an error says: null when the list cannot be verified. */
function saved(workspace: string, person: Person, password: string): boolean | null {
  try {
    const now = listVerifiedUsers(workspace).users.find(user => user.userId === person.userId);
    return now !== undefined && verifyPassword(password, now.passwordHash);
  } catch { return null; }
}

/** One right code, typed by the person. All of it is on record, and nothing has changed yet. */
async function acceptedCode(workspace: string, person: Person, account: FactorAccount, throttle: LoginThrottle, io: Terminal):
  Promise<{ code: string; outcome: RecoveredPassword }> {
  const code = await io.ask(say.question(person.username), value => value.trim() !== "" || say.empty);
  const found = spareCode(account, code, false);
  if ("refused" in found) {
    // After five wrong codes AMC did not look at this one, so it does not count as a try.
    if (found.refused === "wrong") throttle.fail(person.username, COUNTED_AS, true);
    return refuse(workspace, `code ${found.refused}`, found.refused === "wrong" ? say.wrong(person.username) : say.paused(person.username), person);
  }
  try { await record(workspace, "code-accepted", person); }
  catch (error) { throw new Error(say.notWritten, { cause: error }); }
  const outcome: RecoveredPassword = { username: person.username, codesLeft: found.left, phoneWorks: found.phoneWorks };
  const warning = say.beforeLast(outcome);
  // A person who breaks off here has not said yes.
  if (warning && !await io.confirm(warning).catch(() => false)) return refuse(workspace, "stopped by the person", say.stopped, person, { stage: "not-saved" });
  return { code, outcome };
}

/** The code leaves its list right before the new password takes its place. When that last step fails, the code is gone, and the words say so. */
async function savePassword(workspace: string, person: Person, account: FactorAccount, password: string, code: string, codesLeft: number): Promise<void> {
  let spent = false;
  try {
    await setUserPasswordAsync({ workspace, username: person.username, password }, {
      actor: { kind: "spare-code", osUser: osUserName(), codesLeft },
      beforeWrite() {
        if ("refused" in spareCode(account, code, true)) throw new UsersChangedError();
        spent = true;
      }
    });
  } catch (error) {
    const state = saved(workspace, person, password);
    if (state !== true) await refuse(workspace, state === null ? "list of accounts damaged" : "not saved",
      say.notSaved({ error, damaged: state === null, codeWorks: !spent && codeStillWorks(account, code, error) }), person,
      { stage: "not-saved", ...(!say.explains(error) && { cause: error }) });
  }
}

export async function setPasswordWithSpareCode(input: { workspace: string; username: string; newPassword: () => Promise<string> },
  io: Terminal): Promise<RecoveredPassword> {
  const { workspace } = input;
  await assertPersonHere(workspace, io);
  const { person, account } = await ownerWithCodes(workspace, input.username);
  const throttle = createLoginThrottle({ directory: join(workspace, ".amc") });
  await admit(workspace, person, throttle);
  const { code, outcome } = await acceptedCode(workspace, person, account, throttle, io);
  let password: string;
  try { password = await input.newPassword(); }
  catch (error) { return refuse(workspace, "no new password", say.noPassword, person, { stage: "not-saved", ...(!say.explains(error) && { cause: error }) }); }
  await savePassword(workspace, person, account, password, code, outcome.codesLeft);
  // The sign-in page of this computer answers at once, without the rest of an earlier pause.
  try { for (const place of [COUNTED_AS, "127.0.0.1"]) throttle.succeed(person.username, place); }
  catch { /* The password is saved. A pause that stays ends by itself. */ }
  return outcome;
}

/** Somebody else changed the accounts at the same moment, perhaps with this very code. Any other failure left the list of codes alone. */
function codeStillWorks(account: FactorAccount, code: string, error: unknown): boolean {
  if (!(error instanceof UsersChangedError)) return true;
  try { return "left" in spareCode(account, code, false); } catch { return false; }
}
