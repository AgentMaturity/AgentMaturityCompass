/**
 * `amc editor` as the person at the terminal uses it to say what an editor may do: the one question before the text for the
 * editor, the list of the editors that may show AMC's questions, and taking that back.
 */
import inquirer from "inquirer";
import { cliInitiator } from "../approvals/approvalEligibility.js";
import { allowEditor, EDITOR_NAMES, editorPermission, editorPermissions, endEditor, type EditorName } from "../approvals/editorYes.js";
import { AskRefusal } from "../cli/ask/askWords.js";
import { loadLocalVaultPassphrase } from "../vault/localPassphrase.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";
import { vaultPassphraseFromEnv } from "../vault/passphraseFile.js";
import { unlockVault, vaultExists, vaultOpensWith, vaultStatus } from "../vault/vault.js";

/** Opens the key in this process only: with the file that the person named, else with the passphrase that AMC keeps here. */
function openKey(folder: string, passphraseFile: string | undefined): boolean {
  if (!vaultExists(folder)) return false;
  if (vaultStatus(folder).unlocked) return true;
  const scratch: NodeJS.ProcessEnv = { ...process.env, AMC_VAULT_PASSPHRASE: "" };
  const passphrase = passphraseFile !== undefined ? vaultPassphraseFromEnv({ AMC_VAULT_PASSPHRASE_FILE: passphraseFile })
    : loadLocalVaultPassphrase(folder, scratch).loaded ? scratch.AMC_VAULT_PASSPHRASE : null;
  if (!passphrase || !vaultOpensWith(folder, passphrase)) return false;
  unlockVault(folder, passphrase);
  return true;
}

/** Whether the editor may show the questions. Asks once, and only a person at a terminal; a no changes nothing. */
export async function mayShowQuestions(folder: string, editor: EditorName, passphraseFile: string | undefined, log: (line: string) => void): Promise<boolean> {
  if (editorPermission(folder, editor) !== null) return true;
  if (!interactiveOperator({ workspace: folder }).ok || !vaultExists(folder)) return false;
  const name = EDITOR_NAMES[editor];
  log(`Without a yes to the next question, the AI in ${name} only reads, and changes nothing.\nWith a yes, ${name} asks you before each step that changes something, and AMC takes the answer that ${name} sends as yours.\nWhoever uses ${name} on this computer can then say yes in this folder.`);
  const { yes } = await inquirer.createPromptModule({ input: process.stdin, output: process.stderr })<{ yes: boolean }>([
    { type: "confirm", name: "yes", default: false, message: `Let ${name} show AMC's questions and send your answer?` }]);
  if (yes !== true) return false;
  if (!openKey(folder, passphraseFile)) throw new AskRefusal("The key of this folder is locked, so AMC cannot sign your answer. Nothing was changed.");
  await allowEditor(folder, editor, cliInitiator());
  log(`${name} may show AMC's questions in this folder now. Take it back with: amc editor ${editor} --take-back\n`);
  return true;
}

export function editorsNow(folder: string): string[] {
  const held = editorPermissions(folder);
  if (held.length === 0) return ["No editor may show AMC's questions in this folder.", "Type amc editor zed or amc editor jetbrains to put AMC into an editor."];
  return held.map(({ editor, from, givenBy }) =>
    `${EDITOR_NAMES[editor]} may show AMC's questions in this folder and send your answer. ${givenBy} allowed it on ${new Date(from).toLocaleString()}. Take it back with: amc editor ${editor} --take-back`);
}

export async function takeEditorBack(folder: string, editor: EditorName, passphraseFile: string | undefined): Promise<string> {
  const held = editorPermission(folder, editor), name = EDITOR_NAMES[editor];
  if (held === null) return `${name} may not show AMC's questions in this folder. Nothing was changed.`;
  const operator = interactiveOperator({ workspace: folder });
  if (!operator.ok) throw new AskRefusal(`Type this command yourself at a terminal. AMC refused it because ${operatorRefusalText(operator)}.`);
  openKey(folder, passphraseFile);
  const signed = await endEditor(folder, held, cliInitiator());
  return `${name} may not send a yes for this folder any more. That counts at once, also in a chat that is open there.${signed ? "" : " AMC could not sign the record of it."}`;
}
