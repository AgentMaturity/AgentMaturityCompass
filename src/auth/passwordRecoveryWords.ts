/** What a person reads on the way back into an account (passwordRecovery.ts). Never a code, not even a wrong one. */
import { UsersChangedError } from "./authApi.js";
import { PasswordPolicyError } from "./passwordHash.js";

export interface RecoveredPassword {
  username: string;
  codesLeft: number;
  /** False while somebody began to link another phone and did not finish: then the old one does not work. */
  phoneWorks: boolean;
}

/** 32 hexadecimal digits, with or without the dashes of the list. A user name can look like this too, so ask only when no account has it. */
export const hasSpareCodeForm = (value: string): boolean => /^[0-9a-f]{32}$/i.test(value.replace(/[ -]/g, ""));

/** The typed name as it goes into the record. A person can type a spare code into the wrong field, so a name with that form
 * stands there only when an account has it. */
export function nameForRecord(typed: string, exists: () => boolean): string {
  if (!hasSpareCodeForm(typed)) return typed;
  try { if (exists()) return typed; } catch { /* Nobody can say, so the typed name stays out. */ }
  return "a name with the form of a recovery code";
}

const secondOwner = "amc user add --username <new name> --role OWNER, then amc user protect <new name>";
const minutes = (seconds: number): string => { const count = Math.max(1, Math.ceil(seconds / 60)); return count === 1 ? "one minute" : `${count} minutes`; };

export const recoveryWords = {
  /** The command without --spare-code, after a wrong current password: whoever forgot it learns here that there is a way back. */
  forgotten: (name: string) => `That password does not work for ${name}. Nothing changed. Did you forget it? Run amc user password ${name} --spare-code `
    + `and type one of the recovery codes you saved when you linked your phone. No codes? An owner can set a new password for ${name}: Users page, New password beside ${name}.`,
  question: (name: string) => `Spare code for ${name} (one of the eight recovery codes you saved when you linked your phone):`,
  empty: "Type a spare code, or press Ctrl-C to stop.",
  unsigned: "AMC_NO_SIGN is set in this terminal, so AMC cannot keep a record of what happens here, and it does not reset a password without one. "
    + "Unset it, then run the command again. Nothing changed.",
  shell: "Leave amc shell first, then run the command in the terminal itself. Inside the shell a code can show on the screen while you type it. Nothing changed.",
  noPerson: (why: string) => `A person must type the spare code in a terminal on the computer that keeps this workspace. That is not the case here: ${why}. Nothing changed.`,
  noWorkspace: "There is no AMC workspace in this folder. Open the terminal in the folder of your workspace, then run the command again.",
  otherAccount: "This folder belongs to another account of this computer. Open a terminal as that account and run the command again. Nothing changed.",
  vault: "AMC could not open the vault, so it cannot check a spare code or save a password. Run the command again. Say yes to the saved passphrase, "
    + "or type yours when AMC asks. A spare code does not replace the vault passphrase.",
  damagedList: "The list of accounts does not match its signature, so AMC does not change it. Put .amc/users.yaml and .amc/users.yaml.sig back from a backup, "
    + "then run the command again. No backup? Move both files out of .amc and run amc user init. That starts a new list: every account has to be made again.",
  damagedCodes: (name: string) => `AMC cannot read the spare codes of ${name}, because the file with them was changed or damaged. `
    + `Put .amc/studio/operator-factors back from a backup. No backup? Make a new owner here: ${secondOwner}. Nothing changed.`,
  noSuchAccount: "There is no account with that name here. amc user list shows the names.",
  codeOnCommandLine: "A spare code stands in the command you typed, so it is now in the history of this terminal, and it still works. AMC did not use it. "
    + "Run amc user password <your name> --spare-code and type another code when AMC asks. Then link your phone again; that takes every old code off the list.",
  switchedOff: (name: string) => `The account ${name} is switched off. A new password does not switch it on again.`,
  noCodes: (name: string) => `AMC finds no spare codes for ${name} on this computer. An owner gets them by linking a phone here, and a copy of the workspace from git does not hold them. `
    + `Another owner can set a new password for ${name}: Users page, New password beside ${name}. No other owner? Put .amc/studio/operator-factors back from a backup, `
    + `or make a new owner here: ${secondOwner}.`,
  notWritten: "AMC could not keep a record of this, so it goes no further. Nothing changed. Check the free disk space, then run the command again.",
  tooMany: (seconds: number) => `Too many wrong tries. AMC takes the next one in ${minutes(seconds)}. Nothing changed.`,
  wrong: (name: string) => `That code does not work for ${name}. Check it, or take another one; each code works once. Nothing changed.`,
  paused: (name: string) => `Too many wrong codes for ${name} in a row. Wait one minute, then run the command again. Nothing changed.`,
  stopped: "Stopped. Nothing changed, and the code still works.",
  noPassword: "No new password was chosen. Nothing changed, and the code still works. Run the command again.",

  /** Asked before the new password when this code is the last one or no phone works: the way out can end here. */
  beforeLast({ username, codesLeft, phoneWorks }: RecoveredPassword): string | null {
    if (codesLeft > 0) return phoneWorks ? null : `No phone is linked to ${username} at the moment: somebody began to link another one and did not finish. `
      + `After this you need a second code to link a phone. ${codesLeft === 1 ? "One is" : `${codesLeft} are`} left. Set a new password now?`;
    const keep = "Stop here and keep it: let another owner set your password, then use this code to link a phone. "
      + `No other owner? ${secondOwner} makes one, without a code.`;
    return phoneWorks ? `This is the last spare code of ${username}. Is your phone gone too? ${keep} Use the last code for a new password?`
      : `This is the last spare code of ${username}, and no phone is linked at the moment. With it you get a new password and still cannot sign in. ${keep} `
        + "Use the last code for a new password all the same?";
  },

  /** The words already say all there is to know about this failure. Any other one shows its cause below them. */
  explains: (error: unknown) => error instanceof UsersChangedError || error instanceof PasswordPolicyError || (error instanceof Error && error.name === "ExitPromptError"),
  notSaved({ error, damaged, codeWorks }: { error: unknown; damaged: boolean; codeWorks: boolean }): string {
    const code = codeWorks ? "The code still works." : "That code is used up.";
    const again = codeWorks ? "run the command again." : "run the command again with another code.";
    if (damaged) return `${code} ${this.damagedList}`;
    if (error instanceof UsersChangedError) return `The accounts changed while AMC was saving. This run saved nothing. ${code} ${again[0]!.toUpperCase()}${again.slice(1)}`;
    if (error instanceof PasswordPolicyError) return `${error.message}. Nothing changed, and the code still works. Run the command again.`;
    return `AMC could not save the new password. This run saved nothing. ${code} Check the free disk space, then ${again}`;
  },

  done({ username, codesLeft, phoneWorks }: RecoveredPassword): string[] {
    const saved = [`New password saved for ${username}. Every other sign-in of this account has ended.`,
      codesLeft === 0 ? `That was the last spare code of ${username}.` : `That spare code is used up; ${codesLeft} ${codesLeft === 1 ? "is" : "are"} left.`];
    if (!phoneWorks) return [...saved, codesLeft > 0
      ? 'No phone is linked at the moment. Sign in, choose "Use a recovery code" and link one. That takes another code and gives you eight new ones.'
      : `No phone is linked, so nobody can sign in as ${username} now. Make another owner: ${secondOwner}. That needs no code.`];
    if (codesLeft === 0) return [...saved, "Sign in as usual. AMC still asks for the code from your authenticator.",
      `Without that phone nobody can sign in as ${username} any more, and AMC makes new codes only when you link a phone with an old one. `
        + `Add a second owner soon: ${secondOwner}. That needs no code.`];
    return [...saved, 'Sign in as usual. AMC still asks for the code from your authenticator. No phone any more? Choose "Use a recovery code" there; that takes another code.',
      ...(codesLeft > 2 ? [] : ['To get eight new codes, sign in, choose "Use a recovery code" at the second step and link your phone again. That uses one code.'])];
  }
};
