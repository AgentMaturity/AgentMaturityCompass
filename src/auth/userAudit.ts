/**
 * LIVE-VAULT-09: console account changes in the auth audit trail. Each change made by the `amc user` commands or the
 * /users/* routes writes one USER_CHANGE audit event (the signed ledger, mirrored as HUMAN_USER_CHANGE in the human action
 * log) naming the account, the change and who made it. Never a password or its hash.
 */
import { houseChanged } from "../org/houseEvents.js";
import { userInfo } from "node:os";
import type { UserRole } from "./roles.js";
import type { SignInRule, UserRecord } from "./userSchema.js";

/** `by` in a terminal: the account whose session or password proved the right to this change, when the command asks for one. */
export type UserChangeActor = { kind: "cli"; osUser: string; by?: { userId: string; username: string } } | { kind: "session"; userId: string; username: string } | { kind: "terminal-code" }
  /** The person typed a spare code of the account in a terminal (`amc user password --spare-code`). */
  | { kind: "spare-code"; osUser: string; codesLeft: number };
/** The account that made a change, when the way there names one. */
export const changedBy = (actor: UserChangeActor | undefined): { userId: string; username: string } | undefined =>
  actor?.kind === "session" ? actor : actor?.kind === "cli" ? actor.by : undefined;
export interface UserChange {
  action: "first-person" | "named" | "init" | "add" | "revoke" | "roles" | "password" | "full-name" | "signed-out" | "sign-in-rules" | "second-step-on" | "second-step-off"
    | "ends" | "ends-never" | "lent" | "lent-end" | "name-corrected";
  fullName?: string;
  /** The name for signatures before an owner corrected it. */
  formerName?: string;
  username: string;
  userId: string;
  roles?: UserRole[];
  /** The rules for signing in, as they count from now on. */
  signIn?: SignInRule;
  /** When the account ends, and which rights it has beside its own until when. */
  endsTs?: number;
  lent?: UserRecord["lent"];
  /** A new account: who made its first password. An own password: who had made the one that it replaces. */
  passwordFrom?: string;
  /** New roles ended the rights that were lent. */
  lentEnded?: true;
  actor: UserChangeActor;
}

/**
 * The OS account running the command. A uid with no passwd entry (an arbitrary-UID container) has no username and
 * os.userInfo() throws there, so it is recorded as `uid:<n>`: the audit never stops the change it records.
 */
export function osUserName(): string {
  try { return userInfo().username; } catch { return `uid:${process.getuid?.() ?? "unknown"}`; }
}
export function cliActor(by?: { userId: string; username: string }): UserChangeActor {
  return { kind: "cli", osUser: osUserName(), ...(by && { by }) };
}

/** The signed-in console user behind a /users/* request (the admin token never gets this far: LIVE-VAULT-16). */
export function sessionActor(auth: { userId: string | null; username: string | null }): UserChangeActor {
  return { kind: "session", userId: auth.userId ?? "unknown", username: auth.username ?? "unknown" };
}

/**
 * Called after the change it records, which stands whatever happens here: a failed ledger write is reported on stderr
 * with the event name, never thrown. The human-log mirror inside writeStudioAuditEventAsync swallows its own failures by
 * design (src/studio/studioAudit.ts), so those are not reported here.
 */
export async function recordUserChange(workspace: string, change: UserChange): Promise<string | null> {
  try {
    const { writeStudioAuditEventAsync } = await import("../studio/studioAudit.js");
    return (await writeStudioAuditEventAsync({ workspace, auditType: "USER_CHANGE", severity: "MEDIUM", payload: { ...change } })).eventId;
  } catch (error) {
    process.stderr.write(`AMC: the USER_CHANGE audit event (${change.action} ${change.username}) was not written: `
      + `${error instanceof Error ? error.message : String(error)}\n`);
    return null;
  } finally { houseChanged(workspace, "USERS_CHANGED"); }
}
