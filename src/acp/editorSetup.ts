/**
 * `amc editor zed` and `amc editor jetbrains`: the text that a person copies into the settings of the editor, so that the
 * editor can start `amc acp` in this folder. One entry for each AI, so picking the entry picks the AI. AMC writes nothing
 * into the editor's files, and the text holds no key and no passphrase.
 */
import { existsSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { aiInWords, findAi, type AskAi } from "../cli/ask/askAi.js";
import { splitAi } from "../llm/aiCompanies.js";
import { setupDeps } from "../cli/ask/askSetup.js";
import { AskRefusal, NEW_FOLDER } from "../cli/ask/askWords.js";
import { chatDefaults } from "../setup/nativeChatDefaults.js";
import { NATIVE_FIRST_USE_PROVIDERS } from "../setup/nativeFirstUseGuide.js";
import { KEPT_FOLDER_WORDS } from "../vault/keptFolder.js";
import { isWithin } from "../utils/pathSafety.js";
import { loadLocalVaultPassphrase } from "../vault/localPassphrase.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { vaultPassphraseFromEnv } from "../vault/passphraseFile.js";
import { vaultExists, vaultOpensWith } from "../vault/vault.js";
import { aiName } from "../you/aboutYouCompanies.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import { readAboutYou } from "../you/aboutYouStore.js";
import { EDITOR_NAMES, editorNamed } from "../approvals/editorYes.js";
import { NO_TERMINAL } from "./editorKey.js";
import { mayShowQuestions } from "./editorQuestions.js";

const EDITORS = {
  zed: { where: "Open the settings file of Zed: press Cmd+Shift+P or Ctrl+Shift+P, then choose \"zed: open settings file\". Put this into it:" },
  jetbrains: { where: "Open the AI chat of your JetBrains editor, open its menu and choose \"Add Custom Agent\". That opens the file ~/.jetbrains/acp.json. Put this into it:" }
} as const;

export interface EditorOptions { readonly ai?: string; readonly baseUrl?: string; readonly credential?: string; readonly passphraseFile?: string }
interface EditorEntry { readonly type?: "custom"; readonly command: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> }
export interface EditorText { readonly where: string; readonly block: { readonly agent_servers: Readonly<Record<string, EditorEntry>> }; readonly notes: readonly string[] }

/** The file with the passphrase, by its full path. A file inside the folder would come along with a copy of the folder. */
function passphraseEnv(folder: string, file: string | undefined): Record<string, string> {
  // Without the environment: an agent marker of this shell says nothing about the editor.
  const kept = vaultExists(folder) ? loadLocalVaultPassphrase(folder, {}) : { loaded: true };
  if (kept.reason === "agent-mode") throw new AskRefusal(KEPT_FOLDER_WORDS["agent-mode"]);
  if (file === undefined) {
    if (kept.loaded) return {};
    throw new AskRefusal(kept.reason === "unanchored" ? `${KEPT_FOLDER_WORDS.unanchored} ${NO_TERMINAL}` : NO_TERMINAL);
  }
  if (!isAbsolute(file)) throw new AskRefusal(`Give the full path of the file, for example: --passphrase-file ${resolve(folder, "..", "passphrase.txt")}`);
  if (!existsSync(file)) throw new AskRefusal("AMC found no file at the path after --passphrase-file.");
  if (isWithin(folder, realpathSync(file))) throw new AskRefusal("Keep the file with the passphrase outside this folder. Else a copy of the folder takes the passphrase along.");
  let passphrase: string | null;
  try { passphrase = vaultPassphraseFromEnv({ AMC_VAULT_PASSPHRASE_FILE: file }); }
  catch { throw new AskRefusal("AMC cannot use this file. It has to be yours, and nobody else may read it: chmod 600 and its path."); }
  if (passphrase === null || !vaultOpensWith(folder, passphrase)) throw new AskRefusal("The words in this file do not open the key of this folder.");
  return { AMC_VAULT_PASSPHRASE_FILE: realpathSync(file) };
}

export const UNKNOWN_EDITOR = "AMC knows zed and jetbrains. Other editors that speak the Agent Client Protocol can start this command: amc acp.";
const ONE_AI = "Name the AI that the address or the key belongs to, for example: --ai ollama/llama3.2";

/** The AI that was named, else every AI of the person's own list, else the one that `amc chat` would take. */
async function aisFor(folder: string, options: EditorOptions, log: (line: string) => void): Promise<{ readonly ais: readonly AskAi[]; readonly notes: readonly string[] }> {
  const address = { ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }), ...(options.credential === undefined ? {} : { credential: options.credential }) };
  const person = terminalPerson(folder), mine = options.ai === undefined && person !== null ? readAboutYou(person) : null;
  const order = mine === null || mine === "damaged" ? [] : mine.order;
  const ais = order.filter(({ provider }) => NATIVE_FIRST_USE_PROVIDERS.includes(provider) && provider !== "stub");
  const notes = order.filter(one => !ais.includes(one)).map(({ provider }) => `${aiName(provider)} is left out: it answers only on the pages of AMC.`);
  if (ais.length > 0) return { ais: ais.map(({ provider, model }) => ({ provider, model })), notes };
  return { ais: [await findAi({ workspace: folder, agentId: "default", ...(options.ai === undefined ? {} : splitAi(options.ai)), ...address },
    setupDeps(log, interactiveOperator({ workspace: folder }).ok))], notes };
}

export async function editorSetup(editor: string, options: EditorOptions, log: (line: string) => void, folder = realpathSync(process.cwd())): Promise<EditorText> {
  const known = editorNamed(editor);
  if (known === null) throw new AskRefusal(UNKNOWN_EDITOR);
  const name = EDITOR_NAMES[known];
  if (!existsSync(join(folder, ".amc"))) throw new AskRefusal(NEW_FOLDER);
  // One address or one key name fits one company. In the entry of another it would send the key there.
  if (options.ai === undefined && (options.baseUrl !== undefined || options.credential !== undefined)) throw new AskRefusal(ONE_AI);
  const env = passphraseEnv(folder, options.passphraseFile), { ais, notes } = await aisFor(folder, options, log);
  const each = ais.map(ai => ({ ai, ...chatDefaults(folder, ai.provider, ai.model) }));
  // Only an AI that has tools here can ask for a step.
  const asks = each.some(({ tools }) => tools === "workspace") && await mayShowQuestions(folder, known, options.passphraseFile, log);
  // An editor that was started from the desktop does not know where programs are, so every path is a full one.
  const entries = each.map(({ ai, tools, maxTokens }): [string, EditorEntry] => {
    return [`AMC, ${basename(folder)}, ${aiInWords(ai)}`, { ...(known === "zed" ? { type: "custom" as const } : {}), command: process.execPath,
      args: [resolve(process.argv[1]!), "acp", "--provider", ai.provider, ...(ai.model === null ? [] : ["--model", ai.model]),
        ...[ai.baseUrl ?? options.baseUrl].flatMap(address => address === undefined ? [] : ["--base-url", address]), ...(options.credential === undefined ? [] : ["--credential", options.credential]),
        "--max-tokens", maxTokens, ...(tools === "workspace" ? ["--tools", "workspace", "--approval-mode", asks ? "default" : "plan", ...(asks ? ["--editor", known] : [])] : ["--tools", "none"]), "--keep-chats"],
      env }];
  });
  return { where: EDITORS[known].where, block: { agent_servers: Object.fromEntries(entries) },
    notes: [...notes, "When the file has agent_servers already, add only the entries.",
      `Then open the folder ${folder} in ${name} and start a chat with "${entries[0]![0]}". The entry works only for this folder.`,
      "When the file has an entry with this name from another folder, change one of the two names. Else the second takes the place of the first.",
      asks ? `The AI may read the files of this folder. Before each step that changes something ${name} asks you.`
        : `The AI may read the files of this folder. A change is only played through. To get a question before each change instead, type amc editor ${known} at a terminal and answer y.`,
      "An editor that can list chats shows the ones of this folder and can go on with one. A chat stays with the AI and the settings it began with.",
      "After an update of AMC or of Node, type this command again: the places of both programs may have changed."] };
}
