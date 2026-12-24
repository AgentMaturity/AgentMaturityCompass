import inquirer from "inquirer";
import { canConfirmLocalPin, monitorPinStatus, pinMonitorKey, PinDeclined } from "./trust/monitorPin.js";
import type { Command } from "commander";
import { homedir } from "node:os";
import { relative } from "node:path";
import { listUsers, listVerifiedUsers } from "./auth/authApi.js";
import { ensureFirstPerson, peopleState } from "./auth/firstPerson.js";
import { factorConfigured } from "./auth/ownerFactor.js";
import { protectCommand } from "./auth/ownerProofCli.js";
import { countSignIns, revokeUserSessions } from "./auth/sessionRecords.js";
import { cliActor, recordUserChange } from "./auth/userAudit.js";
import { terminalPerson } from "./you/aboutYouPerson.js";
import { issueStartCode, startPerson } from "./auth/startCodes.js";
import { offerMonitorPin } from "./cli-trust-pin-command.js";
import { openFromAnother, overSsh } from "./studio/openFromAnother.js";
import { openPrivately, verifiedStudio } from "./setup/openPrivately.js";
import { mayStartHere } from "./studio/startLink.js";
import { regulatedWorkspace } from "./studio/regulatedWorkspace.js";
import { resolveListenPolicy } from "./studio/listenPolicy.js";
import { interactiveOperator } from "./vault/operatorContext.js";
import { unlockWithRememberedPassphrase } from "./vault/passphraseStore.js";
import { unlockVault, vaultStatus } from "./vault/vault.js";
import type { UserRecord } from "./auth/userSchema.js";
import { realpathSync } from "node:fs";

export function linkTerminal(workspace: string, env = process.env, stdin: {isTTY?: boolean} = process.stdin, stdout: {isTTY?: boolean} = process.stdout): boolean {
  return !!stdout.isTTY && !env.CI && !env.GITHUB_ACTIONS && !env.AMC_STUDIO_DESKTOP && !env.AMC_HOST_DIR &&
    env.AMC_NO_SIGN !== "1" && env.AMC_REPL !== "1" && interactiveOperator({ workspace, env, stdin }).ok;
}

function eligible(workspace: string): boolean {
  const policy = resolveListenPolicy({ env: process.env, hostMode: false });
  return policy.apiHost === "127.0.0.1" && mayStartHere({ workspace, host: policy.apiHost,
    trustedProxyHops: Number(process.env.AMC_TRUSTED_PROXY_HOPS || 0), trustedProxyCidrs: policy.trustedProxyCidrs });
}

export async function prepareFirstChat(workspace: string): Promise<void> {
  if (linkTerminal(workspace) && eligible(workspace)) await ensureFirstPerson(workspace);
}

const say = (line: string) => process.stdout.write(line + "\n");
/** The address of the page, and over SSH how to reach it from the computer in front of the person. */
const sayWithWay = (line: string, base: string) => [line, ...openFromAnother(base)].forEach(say);
const restart = "AMC could not check the running copy of Studio. Type amc down, then amc.";
// A Studio that an agent or a build started keeps their environment, and every link would be refused there.
const noLinks = "The running AMC takes no link. An agent or a build may have started it. Type amc down, then amc.";

async function showLink(workspace: string, base: string, purpose: "owner" | "chat", open: boolean): Promise<void> {
  const code = await issueStartCode(workspace, purpose);
  const page = purpose === "chat" ? "/console/chat#start=" : "/console/login#owner=";
  if (!linkTerminal(workspace) || !eligible(workspace) || (await verifiedStudio(workspace))?.base !== base) throw new Error(restart);
  sayWithWay("Link, for 10 minutes and one use: " + base + page + code, base);
  if (!open) return;
  if (overSsh(process.env)) say("This is a remote session, so AMC opens no browser here.");
  else say(await openPrivately(base + page + code) ? "It opens in your browser now." : "Open the link above in your browser.");
}

/** The link of a named account is signed. If the vault stays locked here, the person signs in as before. */
function canSignLink(workspace: string, person: UserRecord): boolean {
  if (person.namedTs === undefined) return true;
  unlockWithRememberedPassphrase(workspace);
  try { if (!vaultStatus(workspace).unlocked) unlockVault(workspace); return true; }
  catch { return false; }
}

/** The home folder can be a link, as on many servers. The workspace is always the real path, so compare like with like. */
function realHome(): string {
  try { return realpathSync(homedir()); }
  catch { return homedir(); }
}

/** A repeated amc up can use the running listener without receiving any credential from it. */
export async function chatAtTerminal(workspace: string): Promise<boolean> {
  if (!linkTerminal(workspace)) return false;
  const open = process.env.AMC_OPEN_CHAT === "1";
  const studio = await verifiedStudio(workspace);
  if (!studio) { say(restart); return false; }
  const { base } = studio;
  const folder = relative(realHome(), realpathSync(workspace));
  const home = folder === "AMC" || folder === "AMC-workspace";
  say("Folder: " + (home ? "~/" + folder : workspace));
  if (peopleState(workspace) === "nobody" && eligible(workspace)) { say(restart); return false; }
  const person = eligible(workspace) ? startPerson(workspace, "chat") : undefined;
  if (person && person.namedTs === undefined && !studio.links) { say(noLinks); return false; }
  if (person && studio.links && canSignLink(workspace, person)) await showLink(workspace, base, "chat", open);
  else {
    sayWithWay((regulatedWorkspace(workspace) ? "Sign in with your named account at " : "Sign in at ") + base + "/console/login", base);
    if (open) await openPrivately(base + "/console/login");
  }
  say(home ? "AMC runs until you type: amc down" : "AMC runs until you type here: amc down");
  return true;
}

/** Who sits at this terminal: the account named as the computer account, or the only one there is. */
function accountHere(workspace: string): UserRecord | undefined {
  const active = listVerifiedUsers(workspace).users.filter(user => user.status === "ACTIVE"), here = terminalPerson(workspace);
  return active.find(user => user.userId === here) ?? (active.length === 1 ? active[0] : undefined);
}

function openVault(workspace: string, locked: string): void {
  if (vaultStatus(workspace).unlocked) return;
  if (!process.env.AMC_VAULT_PASSPHRASE) throw new Error(locked);
  unlockVault(workspace);
}

const signIns = (count: number) => count === 1 ? "1 sign-in" : `${count} sign-ins`;

async function signOutEverywhere(workspace: string): Promise<void> {
  if (peopleState(workspace) === "nobody") throw new Error("This folder has no account, so nobody is signed in.");
  const person = accountHere(workspace);
  if (!person) throw new Error("AMC cannot tell which account is yours here. Sign in and end your sign-ins under Your profile.");
  openVault(workspace, "AMC signs this change with the keys of this folder. Type amc account --sign-out again. Then answer y, or type your vault passphrase.");
  const count = countSignIns(workspace, person.userId);
  revokeUserSessions(workspace, person.userId);
  await recordUserChange(workspace, { action: "signed-out", username: person.username, userId: person.userId, actor: cliActor() });
  say(count ? `AMC ended ${signIns(count)} of ${person.username}, in all browsers.` : `${person.username} was not signed in anywhere.`);
}

export function registerAccountCommand(program: Command): void {
  program.command("account").description("Make your account and keep your chats on this computer")
    .option("--sign-out", "end your sign-ins to this folder in all browsers").action(async (options: { signOut?: boolean }) => {
    const workspace = process.cwd();
    if (!linkTerminal(workspace)) throw new Error("Type amc account in your own terminal on this computer.");
    if (options.signOut) return signOutEverywhere(workspace);
    const studio = await verifiedStudio(workspace);
    if (!studio) throw new Error("Start AMC in this folder with amc. Then type amc account.");
    const { base } = studio;
    if (peopleState(workspace) === "owner") {
      const owner = listUsers(workspace).find(user => user.status === "ACTIVE" && user.roles.includes("OWNER"));
      if (owner && !factorConfigured({kind:"workspace", root:workspace, userId:owner.userId, username:owner.username})) {
        say("Your account exists. Link your phone now:");
        await protectCommand().parseAsync(["--", owner.username], {from:"user"});
      }
      let person: UserRecord | undefined;
      try { person = accountHere(workspace); } catch { /* The list of accounts does not verify. The sign-in page says what to do. */ }
      say(person ? `You are ${person.username}, ${person.roles.includes("OWNER") ? "an owner of" : "a person in"} this folder. You have ${signIns(countSignIns(workspace, person.userId))} open.`
        : "This folder has an account.");
      sayWithWay("Sign in at " + base + "/console/login", base);
    } else {
      if (!eligible(workspace)) throw new Error("This workspace needs a named owner. Run amc user init --username <you> in the workspace folder.");
      if (!studio.links) throw new Error(noLinks);
      openVault(workspace, "AMC signs your account with the keys of this folder. Type amc account again. Then answer y, or type your vault passphrase.");
      await ensureFirstPerson(workspace);
      say("AMC opens the page where you make your account. Your chats stay yours.");
      await showLink(workspace, base, "owner", true);
    }
    if (!canConfirmLocalPin(workspace) || monitorPinStatus(workspace).admission !== "not-pinned")
      return offerMonitorPin(workspace, false);
    try {
      const pinned = await pinMonitorKey(workspace, {accountConfirm: async fingerprint => {
        say("One key signs all records of this folder. This is its fingerprint:");
        say(fingerprint);
        say("Keep a copy of it outside this folder. If the fingerprint is another one some day, the key was changed.");
        return (await inquirer.prompt<{answer:string}>([{ type:"input", name:"answer",
          message:"Type yes to trust this key on this computer. Press Enter to do it later." }])).answer;
      }});
      say("This computer trusts the key for one year. To renew it, type amc trust pin-monitor.");
      if (pinned.createdRootKey) say("Copy this file to a safe place away from this computer. You need it to renew the trust: " + pinned.createdRootKey);
    } catch (error) {
      if (!(error instanceof PinDeclined)) throw error;
      say("You can trust the key later. Type amc account again.");
    }
  });
}
