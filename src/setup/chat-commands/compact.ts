import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { keptAwayByHooks } from "../../extensions/keptAway.js";
import { field } from "../../llm/programAway.js";
import { handoffDraftRun, writeHandoffDraft } from "../../session/handoffDraft.js";
import { handoffFlags } from "../../session/handoffNote.js";
import { inspectSessionCompaction } from "../../session/sessionCompactionWorkflow.js";
import { isClosedPath } from "../../toolhub/closedPaths.js";
import { readContained } from "../../utils/containedFs.js";
import { toErrorMessage } from "../../utils/errors.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { renderMarkdown } from "../../utils/terminalMarkdown.js";
import { chatCopyFor } from "../nativeChatCopies.js";
import { assertMonth } from "../../studio/personMonth.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import { droppedPath } from "../nativeChatFiles.js";
import { attachAllowedFiles, readBounded } from "../nativeChatInput.js";
import { parseNativeChatResult } from "../nativeChatResult.js";
import type { ChatCommand, ChatCommandView } from "./command.js";
import { size } from "./context.js";
import { chatParts, type ChatPart } from "./parts.js";

/** Below this a short form in six parts saves nothing. */
const LITTLE = 4000;
const DRAFTS = join(".amc", "handoff");
const DRAFT = /^\.amc[\\/]handoff[\\/][^\\/]+\.md$/;
const NOTHING = "Nothing was changed.";
const byHand = "Write it yourself and use /compact @file.md.";

/**
 * One part of the chat as a line: its number, which the next question takes, what it is, how large it is, and how it begins.
 * A part that a person shortened holds the words of that person. Its source is another row, so it is no note of AMC.
 */
function partLine(part: unknown, number: number, parts: ReadonlyMap<unknown, ChatPart> | null): string {
  const { sourceEventId: source, role, kind, bytes } = (part ?? {}) as Record<string, unknown>, own = parts?.get(source);
  const written = own === undefined ? "Message to the AI" : own.ofAmc ? "Note from AMC" : "Your message";
  const what = kind === "image" ? "Picture" : kind === "audio" ? "Sound" : kind === "tool_use" ? "Step" : kind === "tool_result" ? "Result of a step"
    : kind === "thinking" ? "Thinking" : role === "system" ? "Instructions" : role === "user" ? written : role === "assistant" ? "Answer" : "Part";
  const large = typeof bytes === "number" ? size(bytes) : bytes === null ? "not kept any more" : "";
  return `  ${String(number).padStart(3)}  ${what.padEnd(18)}${large.padEnd(12)}${own?.begins ?? ""}`.trimEnd();
}

/** The numbers in "3-6", "3, 4" or "5". Null when they are no numbers of the list that stand next to each other. */
function numbersIn(typed: string, most: number): readonly number[] | null {
  const found = typed.trim().replace(/\s*[-–]\s*/g, "-").split(/[\s,]+/).filter(one => one !== "").flatMap(one => {
    const [from = 0, to = from] = /^\d{1,6}(-\d{1,6})?$/.test(one) ? one.split("-").map(Number) : [];
    return from >= 1 && to >= from && to <= most ? Array.from({ length: to - from + 1 }, (_, at) => from + at) : [0];
  });
  return found.length > 0 && found.every((one, at) => one > 0 && (at === 0 || one === found[at - 1]! + 1)) ? found : null;
}

/** So much text can a short form hold, in bytes. The command takes no more. */
const MOST = 1_000_000;
/** The place in this folder that a name leads to, seen from the folder. Null when it leads out of it, or to nothing. */
function placeOf(workspace: string, path: string): string | null {
  try {
    const place = relative(realpathSync(workspace), realpathSync(path));
    return isAbsolute(place) || /^\.\.([\\/]|$)/.test(place) ? null : place;
  } catch { return null; }
}

/** The person's own short form, or why the AI does not get this file. The name counts and the place that it leads to. What is read here is what goes out. */
async function shortFormAt({ workspace, agentId }: ChatCommandView, name: string): Promise<{ readonly words: string } | { readonly why: string }> {
  const path = resolve(workspace, name), none = { why: `There is no file at ${escapeTerminalControls(path)}.` }, closed = (one: string): boolean => isClosedPath(one.replaceAll("\\", "/"));
  // Looking at a path of another computer can already sign in there.
  try { if (/^[\\/]{2}/.test(name) || !statSync(path).isFile()) return none; } catch { return none; }
  const place = placeOf(workspace, path);
  if (place === null) return { why: "This file lies outside this folder. Copy it into the folder first." };
  const draft = DRAFT.test(place);
  if (!draft && (closed(relative(workspace, path)) || closed(place))) return { why: "This file can hold keys, so AMC does not give it to the AI." };
  if (!draft && (await keptAwayByHooks(workspace, agentId, [path])).size > 0) return { why: "Your hook keeps this file away from the AI." };
  try {
    const bytes = draft ? readContained(realpathSync(workspace), place, MOST) : readBounded(workspace, path, MOST + 1);
    // A second name of the same file can hide which file it is.
    if (bytes.length > MOST || statSync(path).nlink > 1) throw new Error("Not a short form.");
    const words = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return words.trim() === "" ? { why: "This file is empty." } : { words };
  } catch { return { why: "AMC cannot read this file. A short form is plain text of up to 1 MB." }; }
}

/** The words of the person's own short form, asked again while there are none. Null when the person stops. */
async function ownShortForm(chat: ChatCommandView): Promise<string | null> {
  for (;;) {
    const typed = (await chat.question("File with your short form (Enter cancels): "))?.trim();
    if (!typed) return null;
    const found = await shortFormAt(chat, droppedPath(typed.replace(/^@/, "")));
    if ("words" in found) return found.words;
    chat.say(found.why);
  }
}

/** Why `amc session compact` changed nothing. It answers in words for programs, and a person gets these. */
const REFUSED: readonly (readonly [RegExp, string])[] = [
  [/orphan a tool|tool call\/result pair/, "A step and its result go together. Take both or neither."],
  [/system prompts/, "The instructions of AMC stay as they are. Take other parts."],
  [/must be smaller/, "Your short form is not shorter than these parts."],
  [/bounded reason/, "This reason is too long."],
  [/unique ordered origins/, "Up to 256 parts go at once."],
  [/changed/, "The chat went on meanwhile. Type /compact parts again."]
];

/** Shortens single parts of the chat in place, chosen by their numbers in the list. Programs use the ids. */
async function parts(chat: ChatCommandView, sessionId: string): Promise<void> {
  const { workspace, amc, question, say, log, error } = chat;
  const listed = await amc(["session", "compact", sessionId, "--list", "--json"]);
  let head: string, ids: readonly unknown[];
  try {
    const plan = JSON.parse(listed.stdout) as { ok?: boolean; headEventHash?: string; entries?: unknown[]; error?: unknown };
    if (listed.code !== 0 && !listed.truncated && plan.ok === false && typeof plan.error === "string") { error(escapeTerminalControls(plan.error)); return; }
    if (listed.code !== 0 || listed.truncated || plan.ok !== true || typeof plan.headEventHash !== "string" || !Array.isArray(plan.entries)) throw new Error("Invalid compaction listing");
    head = plan.headEventHash;
    ids = plan.entries.map(part => (part as { originEventId?: unknown } | null)?.originEventId);
    if (!ids.every(id => typeof id === "string")) throw new Error("Invalid compaction listing");
    say("The parts of this chat in their order, with their size. Your own short form can take the place of some of them.");
    let known: ReadonlyMap<unknown, ChatPart> | null = null;
    try { known = chatParts(workspace, sessionId); } catch { /* the list says less then */ }
    plan.entries.map((part, at) => partLine(part, at + 1, known)).forEach(log);
  } catch { error("AMC cannot read the parts of this chat. Nothing was changed."); return; }
  let numbers: readonly number[] | null = null;
  while (numbers === null) {
    const typed = await question("Which parts? For example 3-6 (Enter cancels): ");
    if (!typed?.trim()) return;
    numbers = numbersIn(typed, ids.length);
    if (numbers === null) say(`Type numbers from 1 to ${ids.length} that stand next to each other, such as 3-6.`);
  }
  const words = await ownShortForm(chat);
  if (words === null) return;
  const reason = await question("Why? It stands in the record (Enter cancels): ");
  if (!reason?.trim()) return;
  const ran = await amc(["session", "compact", sessionId, "--origins", numbers.map(number => ids[number - 1]).join(","),
    "--summary-file", "-", "--reason", reason.trim(), "--expect-head", head, "--json"], words);
  let said: { ok?: unknown; error?: unknown; replacedBytes?: unknown; replacementBytes?: unknown } = {};
  try { said = JSON.parse(ran.stdout) as typeof said; } catch { /* the last sentence below */ }
  if (ran.code === 0 && said.ok === true && typeof said.replacedBytes === "number" && typeof said.replacementBytes === "number") {
    say(`These parts had ${size(said.replacedBytes)}, and your short form has ${size(said.replacementBytes)}. The AI reads it from your next question on. /verify checks the record.`);
  } else if (said.ok === false && typeof said.error === "string") {
    const why = said.error;
    error(`${REFUSED.find(([words]) => words.test(why))?.[1] ?? "AMC could not shorten these parts."} Nothing was shortened, and the chat is as it was.`);
  } else error("AMC cannot tell whether these parts were shortened. /compact parts shows them as they are now.");
}

/** The next question goes on from this short form. */
function goOn({ own, say }: ChatCommandView, path: string): void {
  own.goOnFrom(path);
  say("Your next question goes on from the short form, in a new chat. This chat stays as it is, and /resume finds it.");
}

/** A short form that the person wrote. The rules for a file behind @ hold here too; AMC's own drafts are the exception. */
async function fromFile(chat: ChatCommandView, sessionId: string, name: string): Promise<void> {
  const { workspace, say, error } = chat, path = resolve(workspace, name);
  if (!DRAFT.test(placeOf(workspace, path) ?? "")) {
    const { notes, pictures } = await attachAllowedFiles(workspace, workspace, `@"${name}"`, [], undefined, chat.agentId);
    if (pictures.length > 0 || name.endsWith("/")) { error(`A short form is a text file. ${NOTHING}`); return; }
    if (!notes[0]?.startsWith("Attached ")) { error(`${notes[0] ?? `There is no file ${escapeTerminalControls(name)} in this folder.`} ${NOTHING}`); return; }
  }
  try { if (handoffFlags({ continueFrom: sessionId, note: path }, workspace)!.note.trim() === "") { say(`This file is empty. ${NOTHING}`); return; } }
  catch (refused) { error(`${escapeTerminalControls(toErrorMessage(refused))} ${NOTHING}`); return; }
  goOn(chat, path);
}

/** The AI of this chat writes the short form, and the person reads it before it counts. */
async function byTheAi(chat: ChatCommandView, sessionId: string, keep: string): Promise<void> {
  const { workspace, provider, model, tools, say, log, error, question, amc, switches } = chat;
  const filled = inspectSessionCompaction(workspace, sessionId).entries.reduce((sum, entry) => sum + (entry.bytes ?? 0), 0);
  if (filled < LITTLE) { say("There is not much to shorten yet."); return; }
  assertMonth(workspace, terminalPerson(workspace), provider);
  let copy;
  try { copy = chatCopyFor(workspace, sessionId, { provider, tools, written: true }); }
  catch { error(`AMC cannot write the short form of this chat yet: the chat cannot be copied. ${byHand}`); return; }
  // An earlier short form stays: the person may have changed it.
  let path = join(DRAFTS, `${sessionId}.md`), out = {};
  for (let n = 2; existsSync(join(workspace, path)); n += 1) { path = join(DRAFTS, `${sessionId}-${n}.md`); out = { out: path }; }
  const all = switches(), of = (flag: string, name: string) => all.includes(flag) ? { [name]: all[all.indexOf(flag) + 1]! } : {};
  const route = { ...of("--provider", "provider"), ...of("--model", "model"), ...of("--base-url", "baseUrl"), ...of("--context-window", "contextWindow"),
    ...of("--credential", "credential"), ...of("--credentials-home", "credentialsHome"), ...of("--credentials-file", "credentialsFile") };
  say(`This asks ${provider === "stub" ? "the stand-in AI" : escapeTerminalControls(model ?? provider)} one question, in a copy of the chat. ${copy === "written" ? "It reads what you both wrote, not the steps with tools. " : ""}It can take a minute.`);
  // The chat starts the run itself, not through `session note-draft`, so that Ctrl-C reaches the program that asks the AI.
  const { args, input } = handoffDraftRun(sessionId, route, { keep, words: copy === "written" ? copy : copy === "words" });
  const ran = await amc(args, input);
  if (ran.cancelRequested) { say(NOTHING); return; }
  try {
    const { leftOut } = writeHandoffDraft(workspace, sessionId, { ...out, route, log: () => {} }, () => ({ status: ran.code, stdout: ran.stdout, stderr: "" }));
    if (leftOut) say(`The AI wrote this short form without ${leftOut} earlier answer${leftOut === 1 ? "" : "s"}. The record and the chat on screen keep every answer.`);
  } catch {
    const result = parseNativeChatResult({ stdout: ran.stdout, truncated: ran.truncated, requestedSessionId: null, forkFrom: sessionId });
    const failed = result.ok && result.summary.endings.at(-1)?.reason === "error" ? result.summary.diagnostics : null;
    const last: unknown = Array.isArray(failed) ? failed.at(-1) : null;
    const large = provider === "ollama" && field(field(last, "guidance"), "code") === "CONTEXT_WINDOW_EXCEEDED";
    const reason = large ? "This chat is too long for this AI. Raise ai.memory-size or choose another AI with /model." : "AMC has no short form of this chat.";
    error(`${reason} ${NOTHING} ${byHand}`);
    return;
  }
  for (;;) {
    let note: string;
    try { ({ note } = handoffFlags({ continueFrom: sessionId, note: join(workspace, path) }, workspace)!); }
    catch (refused) { error(`${escapeTerminalControls(toErrorMessage(refused))} ${NOTHING}`); return; }
    if (Buffer.byteLength(note) >= filled) { say(`The short form is longer than the chat. ${NOTHING}`); return; }
    renderMarkdown(note, process.stdout.columns ?? null).forEach(log);
    const answer = (await question("Go on with this? Type y, n, or e to change it first: "))?.trim().toLowerCase();
    if (answer === "e") {
      if (await question(`Change ${path} in an editor and save it. Then press Enter here: `) === null) return;
      continue;
    }
    if (answer !== "y") { say(`${NOTHING} The short form stays in ${path}, and /compact @${path} takes it later.`); return; }
    goOn(chat, join(workspace, path));
    return;
  }
}

export const compact: ChatCommand = {
  name: "compact",
  also: ["compress"],
  group: "chat",
  pro: true,
  needsChat: true,
  words: "[keep]",
  description: "Make a long chat short",
  changes: true,
  async run(words, chat) {
    const { sessionId } = chat;
    if (sessionId === null || chat.copyWaits) throw new Error("This chat goes on in a copy with your next question. Ask it first.");
    if (words === "parts") await parts(chat, sessionId);
    else if (/^@("[^"\n]+"|[^\s"]+)$/.test(words)) await fromFile(chat, sessionId, words.slice(1).replaceAll("\"", ""));
    else await byTheAi(chat, sessionId, words);
  }
};
