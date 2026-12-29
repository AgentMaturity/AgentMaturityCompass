/** Every sentence of `amc ask`. A refusal says why, and what works instead. */
import { basename } from "node:path";
import { BUSY_AT_START, busyWords, RECORDS_BUSY } from "../../ledger/recordsBusy.js";
import { aiWords } from "../../llm/aiFailures.js";
import { RECORD_DOES_NOT_CHECK_OUT } from "../../session/recordFaults.js";
import { KEPT_FOLDER_WORDS } from "../../vault/keptFolder.js";

/** A reason to stop that a person can act on. Anything else that is thrown is a fault. */
export class AskRefusal extends Error {}

/** The command that a sentence shows, with the AI in its place. */
export const ASK_WITH = (ai: string): string => `amc ask --ai ${ai} "Your question"`;
export const NO_AI = (shown = ASK_WITH): string => `AMC does not know which AI to ask. See the ones you can use with: amc models list. Then name one, for example: ${shown("ollama/llama3.2")}. To use the same one each time, say it once: amc models first ollama/llama3.2.`;
export const NO_MODEL = (ai: string, shown = ASK_WITH): string => `Name the model as well, for example: ${shown(`${ai}/<model>`)}.`;
export const UNKNOWN_AI = (ai: string, known: readonly string[]): string => `AMC does not know the AI company "${ai}". Before the slash it knows: ${known.join(", ")}.`;
export const NO_KEY = (name: string, ref: string): string => `AMC has no key for ${name} yet. Add it once at a terminal: amc credentials set ${ref}. For a script, put it into the environment as ${ref}.`;
export const NO_QUESTION = "Type a question after amc ask, or send one through a pipe.";
export const NOTHING_EARLIER = "There is no earlier question in this folder. Ask without --continue first.";
export const NO_RECORD = (id: string): string => `There is no record ${id} in this folder. See them all with: amc sessions list`;
/** The exact copy of a record takes no steps of some AIs yet (src/session/forkConversation.ts). */
export const NO_COPY = "AMC cannot copy this record with everything in it, so it cannot go on from here. Open the chat in AMC and go on there, or ask a new question.";
/** A terminal acts on these also between double quotes, so a name with one never stands in words to copy. */
const ACTS_IN_QUOTES = /["$`\\!]/;
/** A name with a blank or another sign that a terminal may read in its own way works only in quotes. After @ they are allowed too. */
const quoted = (name: string): string => /^[\p{L}\p{M}\p{N}._/+,:@%-]+$/u.test(name) ? name : `"${name}"`;
/** In the home folder AMC works in a folder of its own, so a file beside it is not there. `names`: each file that did not go along, and what the person typed for it at home. */
export const MOVED = (folder: string, names: readonly (readonly [file: string, typed: string])[]): string =>
  [`AMC works in ~/${folder} here, not in your home folder itself.`, ...names.map(([file, typed]) => ACTS_IN_QUOTES.test(typed) ? `Put the file there and type its name with ${folder}/ in front.`
    : `Put ${quoted(file)} there and type ${quoted(`${folder}/${basename(typed)}${typed.endsWith("/") ? "/" : ""}`)} instead.`)].join(" ");
export const NEW_FOLDER = "AMC does not work in this folder yet. Type amc --yes here once. It makes the folder .amc with the settings, the keys and the records.";
/** `amc ask` alone can also do it on the way. */
export const NEW_FOLDER_ASK = `${NEW_FOLDER} Or add --set-up to this command.`;
export const SET_UP = "AMC set up this folder. The settings, the keys and the records are in the folder .amc.";
export const NOBODY_FOR_A_YES = "Nobody is here to say yes. Leave out --tools ask, or type the command at a terminal.";
export const NO_TOOL_RULES = "This folder has no signed rules for tools yet, so the AI cannot read files here. Take a file along instead: --file notes.md";
export const NO_ANSWER_BY_AI = "No AI wrote this answer. The stand-in only shows how AMC works.";
export const FAULT = "AMC stopped before the answer was there. The error output says why.";
export const STAYED_LOCKED = "The key of this folder stayed locked, so AMC did not ask. AMC signs every answer with it.";
export const WRONG_FILE = "The file in AMC_VAULT_PASSPHRASE_FILE does not open the key of this folder, so AMC did not ask.";

/** Why the key stays locked while nobody is at a terminal. */
export const LOCKED = {
  ...KEPT_FOLDER_WORDS,
  locked: "This computer opens the key of this folder only for a person at a terminal. Type there: amc ask --file error.log \"Your question\". Or name a private file with the passphrase in AMC_VAULT_PASSPHRASE_FILE.",
  unanchored: `${KEPT_FOLDER_WORDS.unanchored} Type amc ask at a terminal and enter the passphrase.`
} as const;

/** Instead of the review instructions of `agent-loop run`, which are written for a script with an account of its own. */
export function waitsForYes(line: string, agentId: string): string | null {
  const id = /^Awaiting native approval ([\w-]+)\./.exec(line)?.[1];
  return id === undefined ? null : `AMC waits for your yes. Open AMC and answer on the page Approvals. See the step here with: amc approvals show --agent ${agentId} ${id}`;
}
export const NOTHING_CHANGED = "The AI wanted to change something. Here it may only read, so nothing was changed. To allow a change, add --tools ask at a terminal.";

/** Why no answer came, by the code of the failure (src/agent/nativeFailureGuidance.ts). Every other code keeps its own sentence. */
export const PROBLEMS: Readonly<Record<string, string>> = {
  [BUSY_AT_START]: busyWords(BUSY_AT_START), [RECORDS_BUSY]: busyWords(RECORDS_BUSY),
  AUTH: "The AI company did not accept your key. Save a new one at a terminal: amc credentials set, and then its name, for example ANTHROPIC_API_KEY.",
  QUOTA: "The credit of your account at the AI company is used up.",
  RATE_LIMIT: aiWords({ code: "AI_BUSY" }, false),
  SERVER: aiWords({ code: "AI_BUSY" }, false),
  TIMEOUT: "The AI took too long. Try again, or choose another one with --ai.",
  TRANSPORT: "AMC could not reach the AI, or the connection broke. Check your connection and the address. An AI on this computer has to run first, for example with: ollama serve",
  INVALID_REQUEST: "This AI does not take this question. Not every AI looks at pictures, reads a PDF or uses tools. Ask without them, or choose another one with --ai.",
  MODEL_UNAVAILABLE: "The AI company does not know this model, or your account may not use it. Choose another one with --ai.",
  HTTP_404: "The AI company or program answered that it does not have what AMC asked for. Check the name of the AI with: amc models list",
  CONTEXT_WINDOW_EXCEEDED: "The question is too long for this AI. Ask with less text, or choose another one with --ai.",
  REFUSAL: "The AI company refused this question.",
  EMPTY_RESPONSE: "The AI sent an empty answer. Try again.",
  KILL_SWITCH_ACTIVE: "An owner stopped AMC or this agent, so AMC sent nothing. An owner can end the stop in AMC under Agents.",
  AMC_MANAGED_MODEL_REFUSED: "Your organisation does not allow this AI, so AMC sent nothing. See what it allows with: amc managed show",
  AMC_PROMPT_HOOK_REFUSED: "A check of this folder, one of yours for all folders or one of your organisation refused this question, so AMC sent nothing.",
  AMC_PROMPT_HOOK_UNTRUSTED: "The checks of this folder or yours for all folders are new or changed, or AMC cannot use them as they are now, so it sent nothing. Open AMC and look at them on the page Hooks. You also see the ones of this folder with: amc native-extension hooks inspect",
  AMC_NATIVE_BUDGET_REFUSED: "A limit that was set for this agent is reached, so AMC sent nothing. See it with: amc budgets status --agent default",
  AMC_EVIDENCE_INTEGRITY: RECORD_DOES_NOT_CHECK_OUT
};

/** How an answer ended when it did not end well, by the end code of `agent-loop run`. */
export const ENDED: Readonly<Record<number, string>> = {
  1: "The AI did not finish this answer.",
  3: "This answer was stopped.",
  4: "The answer reached a limit and stops there. Go on with: amc ask --continue \"Go on\"",
  5: "A rule of this folder stopped this answer.",
  6: "The answer is complete, but one of its steps was refused or did not finish."
};
