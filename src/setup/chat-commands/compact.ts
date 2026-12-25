import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { handoffDraftRun, writeHandoffDraft } from "../../session/handoffDraft.js";
import { handoffFlags } from "../../session/handoffNote.js";
import { inspectSessionCompaction } from "../../session/sessionCompactionWorkflow.js";
import { toErrorMessage } from "../../utils/errors.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { renderMarkdown } from "../../utils/terminalMarkdown.js";
import { chatCopyFor } from "../nativeChatCopies.js";
import { assertMonth } from "../../studio/personMonth.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import { attachMentionedFiles } from "../nativeChatInput.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

/** Below this a short form in six parts saves nothing. */
const LITTLE = 4000;
const DRAFTS = join(".amc", "handoff");
const NOTHING = "Nothing was changed.";
const byHand = "Write it yourself and use /compact @file.md.";

/** Shortens single parts of the chat in place, chosen by their ids. */
async function parts({ workspace, amc, question, log, error }: ChatCommandView, sessionId: string): Promise<void> {
  const listed = await amc(["session", "compact", sessionId, "--list", "--json"]);
  let head: string;
  try {
    const plan = JSON.parse(listed.stdout) as { ok?: boolean; headEventHash?: string; entries?: unknown[]; error?: unknown };
    if (listed.code !== 0 && !listed.truncated && plan.ok === false && typeof plan.error === "string") { error(escapeTerminalControls(plan.error)); return; }
    if (listed.code !== 0 || listed.truncated || plan.ok !== true || typeof plan.headEventHash !== "string" || !Array.isArray(plan.entries)) throw new Error("Invalid compaction listing");
    head = plan.headEventHash;
    log(JSON.stringify(plan.entries, null, 2));
  } catch { error("Could not read a valid compaction plan. The session was not changed."); return; }
  const origins = await question("Ordered origin event IDs to summarize (comma separated; blank cancels): ");
  if (!origins?.trim()) return;
  const summary = await question("UTF-8 summary file path (blank cancels): ");
  if (!summary?.trim()) return;
  const reason = await question("Reason for this compaction (blank cancels): ");
  if (!reason?.trim()) return;
  const compacted = await amc(["session", "compact", sessionId, "--origins", origins.trim(),
    "--summary-file", resolve(workspace, summary.trim()), "--reason", reason.trim(), "--expect-head", head, "--json"]);
  if (compacted.stdout.trim()) log(compacted.stdout.trimEnd());
  if (compacted.code !== 0 || compacted.truncated) error("Compaction refused or did not return a complete receipt. Inspect the session before continuing.");
  else log("Compaction recorded; original evidence is retained. /verify checks reconstruction separately.");
}

/** The next question goes on from this short form. */
function goOn({ own, say }: ChatCommandView, path: string): void {
  own.goOnFrom(path);
  say("Your next question goes on from the short form, in a new chat. This chat stays as it is, and /resume finds it.");
}

/** A short form that the person wrote. The rules for a file behind @ hold here too; AMC's own drafts are the exception. */
function fromFile(chat: ChatCommandView, sessionId: string, name: string): void {
  const { workspace, say, error } = chat, path = resolve(workspace, name);
  if (!/^\.amc[\\/]handoff[\\/][^\\/]+\.md$/.test(relative(workspace, path))) {
    const { notes, pictures } = attachMentionedFiles(workspace, `@"${name}"`);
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
  const route = { ...of("--provider", "provider"), ...of("--model", "model"), ...of("--base-url", "baseUrl"), ...of("--credential", "credential"), ...of("--credentials-home", "credentialsHome"), ...of("--credentials-file", "credentialsFile") };
  say(`This asks ${provider === "stub" ? "the stand-in AI" : escapeTerminalControls(model ?? provider)} one question, in a copy of the chat. ${copy === "written" ? "It reads what you both wrote, not the steps with tools. " : ""}It can take a minute.`);
  // The chat starts the run itself, not through `session note-draft`, so that Ctrl-C reaches the program that asks the AI.
  const { args, input } = handoffDraftRun(sessionId, route, { keep, words: copy === "written" ? copy : copy === "words" });
  const ran = await amc(args, input);
  if (ran.cancelRequested) { say(NOTHING); return; }
  try { writeHandoffDraft(workspace, sessionId, { ...out, route, log: () => {} }, () => ({ status: ran.code, stdout: ran.stdout, stderr: "" })); }
  catch { error(`AMC has no short form of this chat. ${NOTHING} ${byHand}`); return; }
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
    else if (/^@("[^"\n]+"|[^\s"]+)$/.test(words)) fromFile(chat, sessionId, words.slice(1).replaceAll("\"", ""));
    else await byTheAi(chat, sessionId, words);
  }
};
