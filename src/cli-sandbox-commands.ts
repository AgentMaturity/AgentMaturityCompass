import type { Command } from "commander";
import { folderContentVerdict, recordFolderConsent, repairWorkspaceTrustStore, revokeWorkspaceTrust, trustWorkspace, workspaceTrustVerdict } from "./security/workspaceTrust.js";
import { broughtAis } from "./llm/workspaceAis.js";
import { interactiveOperator, operatorRefusalText } from "./vault/operatorContext.js";
import { registerManagedCommands } from "./cli-managed-commands.js";
import { registerSkillsCommands } from "./cli-skills-commands.js";
import { registerHarnessCommands } from "./cli-harness-commands.js";
import { registerFoldersCommand } from "./cli-folders-command.js";
import { registerRulesCommands } from "./cli-rules-commands.js";
import { registerBringCommand, trustedWords } from "./cli-bring-command.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/**
 * `amc trust workspace` (SH-SANDBOX-07): the operator's consent record for a workspace's signed configuration.
 *
 * Attached to the existing `trust` group. Consent is recorded outside the workspace, in the AMC home, so nothing a
 * repository ships can grant it. `--status` only reads; `--revoke` removes the record; `--repair-store` moves an
 * unreadable store aside (never deletes it) so a fresh one can be written.
 */
export function registerSandboxCommands(program: Command): void {
  // HP-22: the organisation floor's commands sit beside the folder-trust ones (src/cli.ts is at its line budget).
  registerManagedCommands(program);
  registerSkillsCommands(program);
  registerHarnessCommands(program); // HP-35
  registerRulesCommands(program); // HL-03
  registerFoldersCommand(program);
  registerBringCommand(program);
  const trust = program.commands.find(command => command.name() === "trust");
  if (trust === undefined) throw new Error("amc trust workspace needs the trust command group registered first");
  trust.command("workspace")
    .description("Trust this workspace's signed configuration (key set, tools policy and presets) on this machine, or show, revoke or repair that record")
    .option("--workspace <dir>", "workspace directory (default: cwd)")
    .option("--status", "show the verdict without recording anything")
    .option("--revoke", "remove this machine's consent record for the workspace")
    .option("--repair-store", "move an unreadable trust store aside so it can be rewritten")
    .option("--json", "print JSON")
    .action(async (opts: { workspace?: string; status?: boolean; revoke?: boolean; repairStore?: boolean; json?: boolean }) => {
      const workspace = opts.workspace ?? process.cwd();
      const emit = (value: Record<string, unknown>, text: string): void => { console.log(opts.json ? JSON.stringify(value, null, 2) : text); };
      if (opts.repairStore) {
        const aside = repairWorkspaceTrustStore();
        emit({ repaired: aside !== null, movedTo: aside }, aside === null ? "The workspace trust store is readable; nothing to repair." : `Moved the unreadable trust store to ${aside}. Trust the workspace again to write a fresh one.`);
        return;
      }
      if (opts.revoke) {
        const removed = revokeWorkspaceTrust(workspace);
        emit({ workspace, revoked: removed }, removed ? `Revoked this machine's trust in ${workspace}.` : `No trust record for ${workspace} on this machine.`);
        return;
      }
      const before = workspaceTrustVerdict(workspace), hosts = broughtAis(workspace)?.hosts ?? [];
      const addresses = hosts.length === 0 ? "" : ` Its file .amc/ais.yaml sends questions for AIs or web searches to ${hosts.join(", ")}.`, known = addresses === "" ? "" : " Trust this folder only when you know who runs that.";
      // HP-19: a folder trusted only because its keys were made here still needs a person's word before its own files load.
      if (!opts.status && before.state === "trusted" && before.reason !== "consented" && !folderContentVerdict(workspace).loaded) {
        const person = interactiveOperator({ workspace });
        if (!person.ok) { console.error(`Trusting this folder's files needs you at your own terminal, and ${operatorRefusalText(person)}. Nothing was changed.`); process.exitCode = 1; return; }
        if (!recordFolderConsent(workspace, "command")) {
          console.error(before.reason === "no-signer"
            ? "This folder has no AMC keys yet, so there is nothing to sign a trust record against. Run amc init here first."
            : "The trust record could not be written; run amc trust workspace --repair-store if the store is unreadable.");
          process.exitCode = 1; return;
        }
        emit({ workspace, state: "trusted", reason: "consented" }, opts.json ? "" : escapeTerminalControls(await trustedWords(workspace)));
        return;
      }
      if (opts.status || before.state === "trusted" || before.state === "refused") {
        const text = before.state === "trusted" ? !opts.status && !opts.json && folderContentVerdict(workspace).loaded ? escapeTerminalControls(await trustedWords(workspace)) : `${workspace}: trusted (${before.reason}).`
          : before.state === "refused" ? `${workspace}: refused: ${before.reason}`
          : before.state === "first-use" ? `${workspace}: not trusted on this machine. It would apply ${before.surface.toolsSummary}.${addresses}${known}`
          : `${workspace}: ${before.changed.join(" and ")} changed since trusted; it would apply ${before.surface.toolsSummary}.${addresses}${known}`;
        emit({ workspace, ...before }, text);
        if (before.state === "refused") process.exitCode = 1;
        return;
      }
      const record = trustWorkspace(workspace, "command");
      emit({ workspace, state: "trusted", record }, opts.json ? "" : escapeTerminalControls([await trustedWords(workspace), ...(addresses === "" ? [] : [addresses.trim()]), "To take the trust back: amc trust workspace --revoke"].join("\n")));
    });
}
