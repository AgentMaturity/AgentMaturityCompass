import { aboutSites, editCommandSites, pickedSites } from "../../rules/commandSites.js";
import { ListRefusal } from "../../rules/listRefusal.js";
import { changeFor, NOT_SIGNED, personRefusal, RULE_WORDS, shellLine, showLines, signChange, tryLines, type AskPerson } from "../../rules/rulesCli.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { isVaultLockedError, VAULT_LOCKED_MESSAGE } from "../../vault/vaultLockedError.js";
import type { ChatCommand } from "./command.js";

const TRY = "/rules try git push says whether that would run.";
const CHANGES = { never: ["git push", "it never runs"], ask: ["git push", "AMC asks each time"], allow: ["npm test", "it runs without a question"], only: ["npm", "commands that begin with this, and no other"],
  reach: ["npm", "commands reach this site or group"], remove: ["git push", "takes the rule away"] } as const;
type Word = keyof typeof CHANGES;
const HOW = Object.entries(CHANGES).map(([word, [example, does]]) => `  ${`/rules ${word} ${example}`.padEnd(24)} ${does}`);

const changeOf = (workspace: string, word: Word, text: string): Parameters<typeof signChange>[1] =>
  word === "reach" ? { edit: editCommandSites(workspace, { ...pickedSites(text.split(/\s+/)), on: true }), tried: aboutSites }
    : changeFor(workspace, word === "remove" ? { remove: text } : { list: RULE_WORDS[word], text });

/** Shows, tries and changes the rules. A change is the one of `amc rules`: the person reads it, says yes to each point that is less strict, and signs. */
export const rules: ChatCommand = {
  name: "rules",
  also: ["permissions", "sandbox"], // the name that people from Claude Code and Codex type
  group: "tools",
  words: "[never …]",
  description: "Show or change what an AI may do here",
  changes: true,
  async run(words, { workspace, agentId, own, question, say: speak, log: print }) {
    const say = (line: string): void => speak(escapeTerminalControls(line)), log = (line: string): void => print(escapeTerminalControls(line));
    const [first = ""] = words.split(/\s+/), text = words.slice(first.length).trim().replace(/^(["'])([^"']*)\1$/, "$2").trim(); // quotes as in a shell
    if (first === "try" && text !== "") { for (const line of tryLines(workspace, text, agentId)) say(line); return; }
    if (!Object.hasOwn(CHANGES, first)) {
      if (words === "") for (const line of [...showLines(workspace), ""]) say(line);
      say(TRY); say("To change a rule here, type one of these:");
      for (const line of HOW) log(line);
      return;
    }
    const word = first as Word, refusal = personRefusal(workspace);
    if (text === "") { say(`Write it behind the word, for example /rules ${word} ${CHANGES[word][0]}.`); return; }
    if (refusal !== null) { say(refusal); if (word !== "reach") log(shellLine(word, text)); return; }
    const ask: AskPerson = async (message) => {
      const end = message.lastIndexOf(". ") + 1; // the point stands before the question
      if (end > 0) say(message.slice(0, end));
      return /^y(?:es)?$/i.test((await question(`${message.slice(end).trim()} (y/N) `))?.trim() ?? "");
    };
    try {
      own.openVault();
      say(await signChange(workspace, changeOf(workspace, word, text), say, ask) === null ? NOT_SIGNED : "AMC signed the change. This chat follows it from your next question on.");
    } catch (error) {
      if (isVaultLockedError(error)) throw new Error(VAULT_LOCKED_MESSAGE, { cause: error });
      throw error instanceof ListRefusal ? new Error(error.message.replace("amc rules show", "/rules"), { cause: error }) : error; // the same command, as it is called here
    }
  }
};
