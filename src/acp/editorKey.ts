/** The key of the folder for `amc acp`: an editor has no terminal, so AMC cannot ask a person for the passphrase. */
import { EDITOR_NAMES, editorNamed, editorPermission, type EditorName } from "../approvals/editorYes.js";
import { KEPT_FOLDER_WORDS, openKeptFolder } from "../vault/keptFolder.js";
import { rememberEditor } from "../vault/nobodyHere.js";
import { vaultExists, vaultStatus } from "../vault/vault.js";
import { AcpKeyLocked } from "./acpStartupRefusal.js";

const NAME_A_FILE = "Name a private file with it: amc editor zed --passphrase-file followed by the full path. For JetBrains, type jetbrains in place of zed.";
export const NO_TERMINAL = `An editor has no terminal, so AMC cannot ask you for the passphrase of this folder. ${NAME_A_FILE}`;

/** How a person gets the questions into the editor. */
export const askInEditor = (editor: EditorName | null): string =>
  `To get such questions in the editor, open a terminal in this folder and type: amc editor ${editor ?? "zed (or jetbrains)"}. Answer y, then put the new text into the settings of the editor.`;

/** Before anything is served. The environment (a passphrase, or a file with it) has opened the key already, at the start of the command. */
export function openKeyForEditor(workspace: string, typed?: string): EditorName | null {
  const editor = typed === undefined ? null : editorNamed(typed);
  if (typed !== undefined && editor === null) throw new Error("--editor takes zed or jetbrains.");
  if (editor !== null) rememberEditor(workspace, { name: EDITOR_NAMES[editor], asks: () => editorPermission(workspace, editor) !== null });
  if (!vaultExists(workspace) || (process.env.AMC_VAULT_PASSPHRASE ?? "") !== "" || vaultStatus(workspace).unlocked) return editor;
  const kept = openKeptFolder(workspace, sentence => { process.stderr.write(`amc acp: ${sentence}\n`); }, askInEditor(editor));
  if (kept.opened) return editor;
  throw new AcpKeyLocked(`The key of this folder is locked, so AMC cannot sign. ${kept.reason === "locked" ? NO_TERMINAL
    : kept.reason === "unanchored" ? `${KEPT_FOLDER_WORDS.unanchored} ${NO_TERMINAL}` : KEPT_FOLDER_WORDS[kept.reason]}`);
}
