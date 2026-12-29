import { aboutSites, editCommandSites, pickedSites } from "../../rules/commandSites.js";
import { aboutNames, editFenceLimits } from "../../rules/fenceLimits.js";
import { ListRefusal } from "../../rules/listRefusal.js";
import { rulesView } from "../../rules/listView.js";
import { changeFor, NOT_SIGNED, personRefusal, RULE_WORDS, shellLine, showLines, signChange, tryLines, updateRules, type AskPerson } from "../../rules/rulesCli.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { isVaultLockedError, VAULT_LOCKED_MESSAGE } from "../../vault/vaultLockedError.js";
import type { ChatCommand } from "./command.js";

const TRY = "/rules try git push says whether that would run.";
const CHANGES = { never: ["git push", "it never runs"], ask: ["git push", "AMC asks each time"], allow: ["npm test", "it runs without a question"], only: ["npm", "commands that begin with this, and no other"],
  reach: ["npm", "commands reach this site or group"], value: ["DATABASE_URL", "commands get the value it has here"], remove: ["git push", "takes any of these away"] } as const;
type Word = keyof typeof CHANGES;
const HOW = Object.entries(CHANGES).map(([word, [example, does]]) => `  ${`/rules ${word} ${example}`.padEnd(26)} ${does}`);

const ALONE = "No. This chat began without helpers. Only /goal uses them here.";
const WITH_HELPERS = "To start a chat whose AI may send out helpers that read, type /exit and then: amc chat --set chat.helpers=on";

/** The row about helpers as the folder says it, when this chat has none all the same. */
function helpersOnlyElsewhere({ rows }: ReturnType<typeof rulesView>, switches: readonly string[]): string | null {
  const row = rows.find(({ id }) => id === "helpers");
  return switches.includes("--no-delegate") && row?.sentence.startsWith("Yes") === true ? row.sentence : null;
}

type Change = Parameters<typeof signChange>[1];
/** A rule for a command first, then a web site or a value that commands have. */
function removal(workspace: string, text: string): Change {
  try { return changeFor(workspace, { remove: text }); } catch (none) {
    const { limits, reach } = rulesView(workspace);
    if (limits?.names?.some(({ name }) => name === text)) return { edit: editFenceLimits(workspace, { name: text, on: false }) };
    if (reach?.own.includes(text) || reach?.sets.some(({ id, on }) => on && id === text)) return { edit: editCommandSites(workspace, { ...pickedSites([text]), on: false }) };
    throw none;
  }
}
const changeOf = (workspace: string, word: Word, text: string): Change => word === "remove" ? removal(workspace, text)
  : word === "reach" ? { edit: editCommandSites(workspace, { ...pickedSites(text.split(/\s+/)), on: true }), tried: aboutSites }
    : word === "value" ? { edit: editFenceLimits(workspace, { name: text, on: true }), tried: aboutNames } : changeFor(workspace, { list: RULE_WORDS[word], text });

/** Shows, tries and changes the rules. A change is the one of `amc rules`: the person reads it, says yes to each point that is less strict, and signs. */
export const rules: ChatCommand = {
  name: "rules",
  also: ["permissions", "sandbox"], // the name that people from Claude Code and Codex type
  group: "tools",
  words: "[update …]",
  description: "Show or change what an AI may do here",
  changes: true,
  async run(words, { workspace, agentId, switches, own, question, say: speak, log: print }) {
    const say = (line: string): void => speak(escapeTerminalControls(line)), log = (line: string): void => print(escapeTerminalControls(line));
    const [first = ""] = words.split(/\s+/), text = words.slice(first.length).trim().replace(/^(["'])([^"']*)\1$/, "$2").trim(); // quotes as in a shell
    if (first === "try" && text !== "") { for (const line of tryLines(workspace, text, agentId)) say(line); return; }
    if (first !== "update" && !Object.hasOwn(CHANGES, first)) {
      const seen = rulesView(workspace), values = seen.limits?.names ?? [], elsewhere = words === "" ? helpersOnlyElsewhere(seen, switches()) : null;
      if (words === "") for (const line of [...showLines(workspace, seen), ...(values.length === 0 ? [] : [`Commands get: ${values.map(({ name, set }) => set ? name : `${name} (no value here)`).join(", ")}`]), ""])
        say(elsewhere !== null && line.endsWith(elsewhere) ? line.slice(0, -elsewhere.length) + ALONE : line);
      say(TRY); say("To change a rule here, type one of these:");
      for (const line of HOW) log(line);
      if (elsewhere !== null) { log(""); say(WITH_HELPERS); }
      return;
    }
    const ask: AskPerson = async (message) => {
      const end = message.lastIndexOf(". ") + 1; // the point stands before the question
      if (end > 0) say(message.slice(0, end));
      return /^y(?:es)?$/i.test((await question(`${message.slice(end).trim()} (y/N) `))?.trim() ?? "");
    };
    try {
      if (first === "update") {
        if (text !== "" && text !== "--back") { say("Type /rules update to review the working rules, or /rules update --back to go back."); return; }
        const { message } = await updateRules(workspace, { inChat: true, back: text === "--back", say, ...(process.stdin.isTTY && { ask }), open: own.openVault });
        say(message);
        return;
      }
      const word = first as Word, refusal = personRefusal(workspace);
      if (text === "") { say(`Write it behind the word, for example /rules ${word} ${CHANGES[word][0]}.`); return; }
      if (refusal !== null) { say(refusal); if (word !== "reach" && word !== "value") log(shellLine(word, text)); return; }
      own.openVault();
      say(await signChange(workspace, changeOf(workspace, word, text), say, ask) === null ? NOT_SIGNED : "AMC signed the change. This chat follows it from your next question on.");
    } catch (error) {
      if (isVaultLockedError(error)) throw new Error(VAULT_LOCKED_MESSAGE, { cause: error });
      throw error instanceof ListRefusal ? new Error(error.message.replace("amc rules show", "/rules"), { cause: error }) : error; // the same command, as it is called here
    }
  }
};
