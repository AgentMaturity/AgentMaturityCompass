/**
 * The `amc user ...` command group: console accounts in the signed .amc/users.yaml.
 *
 * Moved out of cli.ts whole (LIVE-VAULT-06) when `password`, `--password-file` and `init --force` were added: the ratchet
 * prices growth in cli.ts, and the group is a self-contained unit in the same shape as cli-lease-commands.ts.
 */
import { userInfo } from "node:os";
import chalk from "chalk";
import inquirer from "inquirer";
import { AUTHENTICATOR_FILE, ownerCodeReader, protectCommand } from "./auth/ownerProofCli.js";
import { readAccountSecret } from "./auth/accountSecret.js";
import type { PasswordProof } from "./auth/passwordSession.js";
import { maskedPrompt, promptNewSecret } from "./cli/initPassphrase.js";
import { hasSpareCodeForm, recoveryWords } from "./auth/passwordRecoveryWords.js";
import type { Command } from "commander";
import { lendCli } from "./auth/accountTimes.js";
import { peopleState } from "./auth/firstPerson.js";
import { assertEndDay, endOfDay, normalizeUsername } from "./auth/userSchema.js";
import { oneLineText } from "./utils/terminalEscape.js";
import { interactiveOperator } from "./vault/operatorContext.js";
import { MIN_PASSWORD_LENGTH } from "./auth/passwordHash.js";
import {
  parseRolesCsv,
  userAddCliAsync as userAddCli,
  userInitCliAsync as userInitCli,
  userListCli,
  userPasswordCliAsync,
  userRevokeCliAsync as userRevokeCli,
  userRoleSetCliAsync as userRoleSetCli,
  userVerifyCli
} from "./auth/authCli.js";

const PASSWORD_FILE = ["--password-file <path>", "read the password from your own private file with mode 0600"] as const;
const TOO_SHORT = `password must be at least ${MIN_PASSWORD_LENGTH} characters`;

/** --password-file's trimmed contents, else a masked prompt. A shell without a terminal must name a file: never an inline password (argv). */
export async function accountPassword(username: string, passwordFile: string | undefined, firstOwnerPipe = false): Promise<string> {
  if (passwordFile !== undefined) {
    const password = readAccountSecret(passwordFile, "password", firstOwnerPipe);
    if (password.length < MIN_PASSWORD_LENGTH) throw new Error(TOO_SHORT);
    return password;
  }
  if (process.stdin.isTTY !== true) throw new Error("No terminal for the password prompt: pass --password-file <path> (a private file holding the password).");
  return promptNewSecret(`Password for ${username}`, MIN_PASSWORD_LENGTH);
}

/** --username, else (in a terminal) the OS user name, said aloud; without a terminal the option stays required. */
function ownerUsername(given: string | undefined): string {
  if (given !== undefined) return given;
  if (process.stdin.isTTY !== true) throw new Error("To create your first console account without a terminal, run amc user init --username <name> --password-file <path> with a private password file.");
  const name = userInfo().username;
  console.log(`Using your OS user name: ${name} (pass --username to choose another).`);
  return name;
}

const dayWords = (ts: number): string => new Date(ts).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const OLDER = "Every AMC that opens this folder must have this version. An older one drops the day when it saves the list of accounts.";

type ProofOptions = { authenticatorFile?: string; sessionFile?: string; currentPasswordFile?: string; asUser?: string };
const SESSION = ["--session-file <path>", "prove your current local session with a private file"] as const;
const CURRENT = ["--current-password-file <path>", "start a temporary password session using your current password"] as const;
const ACTOR = ["--as-user <username>", "sign in as this owner to manage another account"] as const;

async function proofFor(username: string, opts: ProofOptions): Promise<PasswordProof | undefined> {
  if (opts.sessionFile !== undefined) {
    if (opts.currentPasswordFile !== undefined || opts.asUser !== undefined || opts.authenticatorFile !== undefined) throw new Error("Use one method of proving your session.");
    return { token: readAccountSecret(opts.sessionFile, "session") };
  }
  const actor = opts.asUser ?? username, readCode = ownerCodeReader(opts.authenticatorFile);
  if (opts.currentPasswordFile !== undefined)
    return { username: actor, readCode, currentPassword: readAccountSecret(opts.currentPasswordFile, "current password") };
  if (process.stdin.isTTY !== true) return undefined;
  return { username: actor, readCode, typed: true, currentPassword: await maskedPrompt(`Current password for ${actor}`, value => value.length > 0 || "Enter your current password") };
}

/** The way back for an owner who forgot the password: this terminal, one spare code, a new password. */
async function passwordWithSpareCode(username: string, opts: { passwordFile?: string } & ProofOptions): Promise<void> {
  if (opts.sessionFile !== undefined || opts.currentPasswordFile !== undefined || opts.asUser !== undefined || opts.authenticatorFile !== undefined)
    throw new Error("Use one method of proving your session.");
  const { setPasswordWithSpareCode } = await import("./auth/passwordRecovery.js");
  const done = await setPasswordWithSpareCode({ workspace: process.cwd(), username, newPassword: () => accountPassword(username, opts.passwordFile) }, {
    ask: maskedPrompt,
    confirm: async message => (await inquirer.prompt<{ goOn: boolean }>([{ type: "confirm", name: "goOn", message, default: false }])).goOn
  });
  const [saved, ...next] = recoveryWords.done(done);
  console.log(chalk.green(saved));
  for (const line of next) console.log(line);
}

/** A code typed behind the command never reaches AMC, but it stays in the history of the terminal: the refusal says so. */
function usageError(text: string): string {
  const words = process.argv.slice(2).map(word => word.slice(word.indexOf("=") + 1));
  return words.some((word, index) => hasSpareCodeForm(word) || hasSpareCodeForm(words.slice(index, index + 4).join(""))) ? `${recoveryWords.codeOnCommandLine}\n` : text;
}

/** Count the accounts that can sign in now, as on the page People. */
async function confirmLastPerson(workspace: string, username: string, yes: boolean): Promise<boolean> {
  const active = userListCli(workspace).filter(person => person.status === "ACTIVE");
  if (active.length !== 2) return true;
  const leaving = active.find(person => person.username.toLowerCase() === normalizeUsername(username).toLowerCase());
  if (!leaving || !active.some(person => person !== leaving && person.roles.includes("OWNER") && person.endsTs === undefined)) return true;
  process.stderr.write("One person would be left. The owner could say yes alone to some steps.\n"
    + "The agents you have now go on as they are. The next change of a plan still needs a yes from somebody else.\n");
  if (yes) return true;
  if (!interactiveOperator({ workspace }).ok) throw new Error("Nothing changed. To take the last other person out, add --yes to this command.");
  try {
    const ask = inquirer.createPromptModule({ input: process.stdin, output: process.stderr });
    const message = `This cannot be undone. Take ${oneLineText(leaving.username)} out?`;
    return (await ask<{ remove: boolean }>([{ type: "confirm", name: "remove", default: false, message }])).remove === true;
  } catch { return false; }
}

export function registerUserCommands(program: Command): void {
  const user = program.command("user").description("Multi-user RBAC account management");
  user.addCommand(protectCommand());

  user
    .command("init")
    .description("Initialize signed users.yaml with first OWNER user")
    .option("--username <name>", "owner username (in a terminal, defaults to your OS user name)")
    .option(...PASSWORD_FILE)
    .option("--force", "replace every account after proving your owner session", false)
    .option(...SESSION).option(...CURRENT).option(...ACTOR).option(...AUTHENTICATOR_FILE)
    .action(async (opts: { username?: string; passwordFile?: string; force: boolean } & ProofOptions) => {
      if (!opts.force && peopleState(process.cwd()) === "owner") {
        throw new Error("users.yaml already exists; pass --force to replace every account, or use amc user add");
      }
      const username = ownerUsername(opts.username);
      const created = await userInitCli({
        workspace: process.cwd(),
        username,
        password: await accountPassword(username, opts.passwordFile, !opts.force)
      }, opts.force, opts.force ? await proofFor(username, opts) : undefined);
      console.log(chalk.green(`Users config created: ${created.path}`));
      console.log(`Signature: ${created.sigPath}`);
      console.log(`Owner: ${created.username} roles=${created.roles.join(",")}`);
      console.log("Run amc user protect <username> to pair an authenticator, then sign in at the address printed by amc up.");
    });

  user
    .command("add")
    .description("Add a user with RBAC roles")
    .requiredOption("--username <name>", "username")
    .requiredOption("--role <roles>", "comma-separated roles, e.g. APPROVER or OWNER,APPROVER")
    .option(...PASSWORD_FILE)
    .option("--full-name <name>", "printed name shown on this user's electronic signatures (default: the username)")
    .option("--until <day>", "last day of this account, for example 2027-01-08")
    .action(async (opts: { username: string; role: string; passwordFile?: string; fullName?: string; until?: string }) => {
      const endsTs = opts.until === undefined ? undefined : endOfDay(opts.until);
      if (endsTs !== undefined) assertEndDay(endsTs);
      const created = await userAddCli({
        workspace: process.cwd(),
        username: opts.username,
        roles: parseRolesCsv(opts.role),
        ...(opts.fullName === undefined ? {} : { fullName: opts.fullName }),
        ...(endsTs === undefined ? {} : { endsTs }),
        password: await accountPassword(opts.username, opts.passwordFile)
      });
      console.log(chalk.green(`User added: ${created.username}`));
      console.log(`Roles: ${created.roles.join(",")}`);
      if (endsTs !== undefined) console.log(`Last day: ${dayWords(endsTs)}. ${OLDER}`);
    });

  user
    .command("lend")
    .description("Give somebody a role until a day, while another person is away")
    .argument("<username>", "who answers")
    .option("--role <roles>", "approver, auditor or operator")
    .option("--until <day>", "last day, for example 2027-01-08")
    .option("--for <name>", "who is away")
    .option("--end", "take the lent role back now", false)
    .action(async (username: string, opts: { role?: string; until?: string; for?: string; end: boolean }) => {
      const { lent, ...person } = await lendCli({ workspace: process.cwd(), username, roles: opts.role === undefined ? [] : parseRolesCsv(opts.role), until: opts.until, for: opts.for, end: opts.end });
      if (!lent) return console.log(chalk.green(`${person.username} has only the own roles again: ${person.roles.join(",")}`));
      console.log(chalk.green(`${person.username} also has ${lent.roles.join(",")}${lent.for ? ` for ${lent.for}` : ""} until the end of ${dayWords(lent.untilTs)}.`));
      console.log(`${person.username} answers under their own name and signs in again. ${OLDER}`);
    });

  user
    .command("list")
    .description("List RBAC users")
    .action(() => {
      const rows = userListCli(process.cwd());
      if (rows.length === 0) {
        console.log("No users configured.");
        return;
      }
      for (const row of rows) {
        console.log(`${row.username} | roles=${row.roles.join(",")} | status=${row.ended ? "ENDED" : row.status} | created=${new Date(row.createdTs).toISOString()}`
          + (row.endsTs === undefined ? "" : ` | last day=${dayWords(row.endsTs)}`)
          + (row.lent === undefined ? "" : ` | lent=${row.lent.roles.join(",")}${row.lent.for ? ` for ${row.lent.for}` : ""} until ${dayWords(row.lent.untilTs)}`));
      }
    });

  user
    .command("revoke")
    .description("Revoke a user account")
    .argument("<username>")
    .option("--yes", "confirm taking out the last other person without a question")
    .action(async (username: string, _opts: unknown, command: Command) => {
      const workspace = process.cwd();
      if (!await confirmLastPerson(workspace, username, command.optsWithGlobals().yes === true)) {
        process.stderr.write("Nothing changed.\n");
        return;
      }
      const out = await userRevokeCli({ workspace, username });
      if (out.notice) process.stderr.write(out.notice + "\n");
      console.log(chalk.green(`User updated: ${out.username} status=${out.status}`));
    });

  user
    .command("password")
    .description("Set a new password for a console account; its signed-in sessions end")
    .argument("<username>")
    .option(...PASSWORD_FILE)
    .option(...SESSION).option(...CURRENT).option(...ACTOR).option(...AUTHENTICATOR_FILE)
    .option("--spare-code", "you forgot the password: type one of your spare codes in this terminal", false)
    .configureOutput({ outputError: (text, write) => { write(usageError(text)); } })
    .action(async (username: string, opts: { passwordFile?: string; spareCode: boolean } & ProofOptions) => {
      if (opts.spareCode) return passwordWithSpareCode(username, opts);
      const out = await userPasswordCliAsync({ workspace: process.cwd(), username, password: await accountPassword(username, opts.passwordFile) }, await proofFor(username, opts));
      console.log(chalk.green(`Password updated: ${out.username} (every session signed in with the old password has ended)`));
    });

  user
    .command("role")
    .description("Set user roles")
    .command("set")
    .description("Replace roles for a user")
    .argument("<username>")
    .requiredOption("--roles <roles>", "comma-separated roles")
    .action(async (username: string, opts: { roles: string }) => {
      const out = await userRoleSetCli({
        workspace: process.cwd(),
        username,
        roles: parseRolesCsv(opts.roles)
      });
      console.log(chalk.green(`User roles updated: ${out.username}`));
      console.log(`Roles: ${out.roles.join(",")}`);
      if (out.lentEnded) console.log(`The lent rights of ${out.username} ended with it.`);
    });

  user
    .command("verify")
    .description("Verify users.yaml signature")
    .action(() => {
      const verify = userVerifyCli(process.cwd());
      if (verify.valid) {
        console.log(chalk.green(`Users signature valid: ${verify.sigPath}`));
        return;
      }
      console.log(chalk.red(`Users signature invalid: ${verify.reason ?? "unknown reason"}`));
      process.exit(1);
    });
}
