/**
 * Whose lines a chat may use, and whether the project allows them. When nothing fits, nobody's lines are used, never
 * somebody else's.
 */
import { userInfo } from "node:os";
import { listVerifiedUsers, usersConfigPath } from "../auth/authApi.js";
import { firstPerson } from "../auth/firstPerson.js";
import { regulatedLeaseProfile } from "../leases/regulatedProfile.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { pathExists } from "../utils/fs.js";
import { AboutYouError } from "./aboutYouStore.js";
import { countsHere, THIS_COMPUTER } from "./personalFile.js";

const BROWSER_PERSON = /^(?:session:)?(?:LOCAL_USER|WORKSPACE_ROUTER):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** The account number behind a browser chat, or null: nobody stands behind the administrator token and the demo. */
export function browserPerson(principal: string | undefined): string | null {
  return BROWSER_PERSON.exec(principal ?? "")?.[1] ?? null;
}

/**
 * Whose About you a page or a chat in the browser uses. The person at this computer who has no account of their own has the
 * file of the terminal, so every folder begins with the lines they wrote once. An account with a name has its own file.
 * `noPassword`: the browser was let in by a link, which opens no file of an account with a name. Settings, private chats
 * and the limit for a month ask {@link browserPerson}.
 */
export function pagePerson(workspace: string, principal: string | undefined, noPassword = false): string | null {
  const person = browserPerson(principal), own = noPassword ? null : person;
  if (person === null || !pathExists(usersConfigPath(workspace))) return own;
  try { return firstPerson(listVerifiedUsers(workspace).users)?.userId === person ? THIS_COMPUTER : own; } catch { return own; }
}

/** The people whose mark in a chat stands for this one: an account that began without a name goes on with its chats of that time. */
export function markedAs(workspace: string, person: string): readonly string[] {
  if (person === THIS_COMPUTER || !pathExists(usersConfigPath(workspace))) return [person];
  try { return listVerifiedUsers(workspace).users.some(user => user.userId === person && user.namedTs !== undefined) ? [person, THIS_COMPUTER] : [person]; }
  catch { return [person]; }
}

/**
 * At a terminal: the active account named as the computer account (the rule of src/leases/runLease.ts), this computer
 * when the folder has no such account, or null when the list of accounts does not verify.
 */
export function terminalPerson(workspace: string): string | null {
  if (!pathExists(usersConfigPath(workspace))) return THIS_COMPUTER;
  try {
    const { username } = userInfo(), { users } = listVerifiedUsers(workspace), mine = users.find(user => user.username === username && user.status === "ACTIVE")?.userId;
    if (mine === undefined) return THIS_COMPUTER;
    if (users.length === 1) countsHere(mine);
    return mine;
  } catch { return null; }
}

export const NOBODY = "The administrator key and the demo have no account, so AMC keeps nothing about you here. Sign in with your own account.";

export interface AboutYouAllowed { readonly allowed: boolean; /** The sentence for the person when it is not allowed. */ readonly reason: string | null }

/** Whether the AI may get a person's lines in this project. A regulated project says no until the organisation says yes. */
export function aboutYouAllowed(workspace: string): AboutYouAllowed {
  const managed = loadManagedState();
  if (managed.state === "refused") return no("AMC cannot read your organisation's settings on this computer, so no AI gets your lines.");
  const choice = managed.state === "active" ? managed.policy.floor.person?.aboutYou : undefined;
  if (choice === false) return no("Your organisation switched this off on this computer, so no AI gets your lines.");
  const { regulated, verified } = choice === undefined ? regulatedLeaseProfile(workspace) : { regulated: false, verified: true };
  if (!verified) return no("AMC cannot check the rules of this folder, so no AI gets your lines here. If this is your home folder, go to another folder.");
  return regulated ? no("This project is regulated. No AI gets your lines here until your organisation switches that on.") : { allowed: true, reason: null };
}

const no = (reason: string): AboutYouAllowed => ({ allowed: false, reason });

/** New words are kept only where an AI may get them. */
export function assertAboutYouAllowed(workspace: string): void {
  const { reason } = aboutYouAllowed(workspace);
  if (reason !== null) throw new AboutYouError("NOT_ALLOWED", 403, reason);
}
