import { closeSync, constants, fchmodSync, fstatSync, openSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Command } from "commander";
import { maskedPrompt } from "../cli/initPassphrase.js";
import { getMode } from "../mode/mode.js";
import { unlockVault, vaultStatus } from "../vault/vault.js";
import { agentMarker } from "../vault/operatorContext.js";
import { listAccessibleWorkspaces, listHostUsers } from "../workspaces/hostDb.js";
import { readAccountSecret } from "./accountSecret.js";
import { listVerifiedUsers } from "./authApi.js";
import { factorConfigured, type FactorAccount } from "./ownerFactor.js";
import { issueOwnerLink } from "./ownerLink.js";

export const AUTHENTICATOR_FILE = ["--authenticator-file <path>", "read the current six-digit owner code from a private file with mode 0600"] as const;

export function ownerCodeReader(file?: string) {
  if (file !== undefined) return async () => readAccountSecret(file, "authenticator");
  if (process.stdin.isTTY) return () => maskedPrompt("Current authenticator code", code =>
    /^[0-9]{6}$/.test(code.trim()) || "Enter six digits");
  return undefined;
}

function provide(account: FactorAccount, output?: string) {
  if (agentMarker() || getMode(account.root) !== "owner" || getMode(process.cwd()) !== "owner")
    throw new Error("Use an operator terminal outside an agent session.");
  if (account.kind === "workspace" && !vaultStatus(account.root).unlocked) unlockVault(account.root);
  if (output === undefined) {
    if (!process.stdout.isTTY) throw new Error("Use a terminal or choose a new private file with --out.");
    process.stdout.write("Private setup code for the next ten minutes\n" + issueOwnerLink(account) + "\n");
    return;
  }
  if (process.platform === "win32") throw new Error("Use the interactive terminal for the setup code.");
  if (factorConfigured(account)) throw new Error("Already linked. Use your authenticator or one of your recovery codes.");
  const fd = openSync(output, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    fchmodSync(fd, 0o600);
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.geteuid?.() || (info.mode & 0o777) !== 0o600)
      throw new Error("A private output file is required.");
    writeFileSync(fd, issueOwnerLink(account) + "\n");
  } finally { closeSync(fd); }
  console.log("Saved a private setup code. Use it in Studio within ten minutes.");
}

export function protectCommand(host = false) {
  const command = new Command("protect").description("Pair an owner's first authenticator with a private setup code")
    .option("--out <file>", "save to a new private file instead of showing the code in this terminal");
  if (host) return command.requiredOption("--dir <path>", "host folder")
    .requiredOption("--username <name>", "host owner or administrator")
    .action((opts: { dir: string; username: string; out?: string }) => {
      const root = resolve(opts.dir);
      const user = listHostUsers(root).find(u => u.username === opts.username && !u.disabled);
      if (!user || (!user.isHostAdmin && !listAccessibleWorkspaces(root, user.username).some(ws => ws.roles.includes("OWNER"))))
        throw new Error("Choose an active host administrator or workspace owner.");
      provide({ kind: "host", root, userId: user.userId, username: user.username }, opts.out);
    });
  return command.argument("<username>").action((username: string, opts: { out?: string }) => {
    const root = process.cwd();
    const user = listVerifiedUsers(root).users.find(u => u.username === username);
    if (!user || user.status !== "ACTIVE" || !user.roles.includes("OWNER")) throw new Error("Choose an active workspace owner.");
    provide({ kind: "workspace", root, userId: user.userId, username: user.username }, opts.out);
  });
}
