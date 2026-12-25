import { randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import { assertNoUsers, listUsers, publishFirstPerson } from "./authApi.js";
import { cliActor } from "./userAudit.js";
import { writeStudioAuditEvent } from "../studio/studioAudit.js";
import { hashPassword } from "./passwordHash.js";
import { keepForAccount } from "../you/aboutYouStore.js";
import { beganHere, countsForItself, countsHere } from "../you/personalFile.js";
import { createUserRecord, type UserRecord } from "./userSchema.js";

export function firstPerson(users: readonly UserRecord[]): UserRecord | undefined {
  const user = users[0];
  return users.length === 1 && user?.status === "ACTIVE" && user.username === "this-computer" &&
    user.namedTs === undefined && user.roles.length === 1 && user.roles[0] === "OPERATOR" ? user : undefined;
}

export function peopleState(workspace: string): "nobody" | "first" | "owner" {
  try { assertNoUsers(workspace); return "nobody"; }
  catch { return firstPerson(listUsers(workspace)) ? "first" : "owner"; }
}

export function assertNoOwner(workspace: string): void {
  if (peopleState(workspace) === "owner") throw new Error("Account files already exist. Use amc user add.");
}

export function assertAccountMade(users: UserRecord[]): void {
  if (firstPerson(users)) throw new Error("Make your own account first. Type: amc account");
}

export function newOwner(input: {username: string; password: string}, users: UserRecord[]): UserRecord {
  const previous = firstPerson(users);
  const owner = createUserRecord({ username: input.username, roles: ["OWNER"], passwordHash: hashPassword(input.password, { username: input.username }) });
  if (!previous) return owner;
  const namedTs = Date.now();
  return { ...owner, userId: previous.userId, createdTs: previous.createdTs, namedTs, passwordChangedTs: namedTs };
}

/** The coding and bootstrap writers finish synchronously. Match the CLI audit without logging a password verifier. */
export function recordNaming(workspace: string, {username, userId, roles}: UserRecord): void {
  try { writeStudioAuditEvent({workspace, auditType:"USER_CHANGE", payload:{action:"named", username, userId, roles, actor:cliActor()}}); }
  catch { process.stderr.write("AMC could not record the account change in the audit log.\n"); }
}

/**
 * What the person told AMC goes along to the first account of a folder. With the name of the computer account it uses the
 * same files as every other folder. Another name, and an account whose number came with the folder, get a copy of the
 * lines from the time before. The account counts without them too.
 */
export function keepWhatWasSaid(workspace: string, { userId, username, namedTs }: UserRecord): void {
  if (isComputerAccount(username) && countsHere(userId, namedTs !== undefined, { workspace })) return;
  if (namedTs === undefined) return;
  try { keepForAccount(userId); }
  catch { process.stderr.write("AMC could not take your lines from About you along to your account. They stay in the file for this computer. Open About you and look at what is there.\n"); }
}

/** Somebody else is about to join the folder. When this cannot be done, nobody joins. */
export function keepApart(workspace: string, users: readonly UserRecord[]): void {
  try { countsForItself(users.map(({ userId }) => userId), { workspace }); }
  catch { throw new Error("Nobody was added. AMC has to give your account settings of its own first, and could not write them. Try again in your own terminal or on the page."); }
}

function isComputerAccount(username: string): boolean {
  try { return userInfo().username === username; } catch { return false; } // an account without an entry names nobody
}

export async function ensureFirstPerson(workspace: string): Promise<void> {
  if (peopleState(workspace) !== "nobody") return;
  const person = createUserRecord({ username: "this-computer", roles: ["OPERATOR"], passwordHash: hashPassword(randomBytes(32).toString("hex")) });
  try { await publishFirstPerson(workspace, person); beganHere(person.userId, { workspace }); }
  catch (error) {
    // Another terminal can win the publication lock. Only a verified list counts.
    if (peopleState(workspace) === "nobody") throw error;
  }
}
