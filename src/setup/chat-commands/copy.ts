import { spawnSync } from "node:child_process";
import { readEventPayload } from "../../session/eventPayload.js";
import { loadSessionEventHistory } from "../../session/sessionEventHistory.js";
import { extractEnvelope } from "../../session/sessionTypes.js";
import { foldSurfaceEntries } from "../../session/surfaceProjection.js";
import { sha256Hex } from "../../utils/hash.js";
import { stripProviderKeys } from "../../utils/providerKeys.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatCommand } from "./command.js";

/** Terminals cut longer texts off that come to them this way. */
const TERMINAL_TAKES = 70_000;

/** The answers of a chat from its checked record, the last one first. Of an answer with steps, what the AI said at its end. */
function answersOf(workspace: string, sessionId: string): { readonly turn: number; readonly rows: readonly string[] }[] {
  const { events } = loadSessionEventHistory({ workspace, sessionId }), places = new Map(events.map(event => [event.id, extractEnvelope(event.meta_json)]));
  const answers = new Map<number, { step: number | null; rows: string[] }>();
  for (const entry of foldSurfaceEntries(events)) {
    const place = places.get(entry.sourceEventId);
    if (entry.role !== "assistant" || entry.part.kind !== "text" || typeof place?.turn !== "number") continue;
    const before = answers.get(place.turn), step = place.step ?? null;
    if (before !== undefined && before.step === step) before.rows.push(entry.sourceEventId);
    else answers.set(place.turn, { step, rows: [entry.sourceEventId] });
  }
  return [...answers].map(([turn, { rows }]) => ({ turn, rows })).sort((one, other) => other.turn - one.turn);
}

/** The words of an answer as the AI wrote them, without signs that steer a terminal. Null when AMC cannot read them. */
function wordsOf(workspace: string, sessionId: string, rows: readonly string[]): string | null {
  const byId = new Map(loadSessionEventHistory({ workspace, sessionId }).events.map(event => [event.id, event])), parts: string[] = [];
  for (const id of rows) {
    const event = byId.get(id), read = event === undefined ? undefined : readEventPayload(workspace, event);
    if (read?.status !== "ok" || sha256Hex(read.bytes) !== event!.payload_sha256) return null;
    parts.push(read.bytes.toString("utf8"));
  }
  return parts.join("").replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

/** Where the answer to the last question of a chat stands; undefined when there is none. A copy also holds the older answers. */
function lastAnswer(workspace: string, sessionId: string): { readonly rows: readonly string[] } | undefined {
  const asked = loadSessionEventHistory({ workspace, sessionId }).events.filter(event => event.event_type === "turn/start").map(event => extractEnvelope(event.meta_json)?.turn).at(-1);
  return answersOf(workspace, sessionId).find(one => one.turn === asked);
}

/** Whether the last question of a chat has an answer in the record; null when AMC cannot read the record. */
export function hasAnswer(workspace: string, sessionId: string): boolean | null {
  try { return lastAnswer(workspace, sessionId) !== undefined; } catch { return null; }
}

/** The words of that answer; null when there is none or AMC cannot read it. */
export function answerText(workspace: string, sessionId: string): string | null {
  const answer = lastAnswer(workspace, sessionId);
  return answer === undefined ? null : wordsOf(workspace, sessionId, answer.rows);
}

/** The programs of this computer that take a text for pasting. Over ssh they would fill the clipboard of the other computer. */
function programs(env: NodeJS.ProcessEnv): readonly (readonly [string, ...string[]])[] {
  if (env.SSH_CONNECTION || env.SSH_TTY) return [];
  if (process.platform === "darwin") return [["pbcopy"]];
  if (process.platform === "win32") return [["clip"]];
  return [...(env.WAYLAND_DISPLAY ? [["wl-copy"] as const] : []), ...(env.DISPLAY ? [["xclip", "-selection", "clipboard"] as const] : [])];
}

/** Hands the text to a program of this computer, or to the terminal itself (OSC 52), which also works over ssh. */
export function copyText(text: string, env: NodeJS.ProcessEnv = process.env, write = (words: string): void => { process.stdout.write(words); }): "copied" | "handed" | "too-long" | "no-way" {
  // `clip` reads the letters of the old code page, unless the text says that it is Unicode.
  const input = process.platform === "win32" ? Buffer.from(`\ufeff${text}`, "utf16le") : Buffer.from(text, "utf8");
  for (const [program, ...words] of programs(env)) {
    if (spawnSync(program, words, { input, stdio: ["pipe", "ignore", "ignore"], timeout: 5000, shell: false, env: { ...stripProviderKeys(env), ...(process.platform === "darwin" ? { LC_CTYPE: "UTF-8" } : {}) } }).status === 0) return "copied";
  }
  if (env.TERM === "dumb") return "no-way";
  const code = Buffer.from(text, "utf8").toString("base64");
  if (code.length > TERMINAL_TAKES) return "too-long";
  write(`\x1b]52;c;${code}\x07`);
  return "handed";
}

export const copy: ChatCommand = {
  name: "copy",
  group: "see",
  words: "[number]",
  description: "Copy the last answer or one before it",
  async run(words, { workspace, sessionId, say }) {
    if (words !== "" && !/^[1-9][0-9]{0,4}$/.test(words)) throw new Error("Type /copy, or /copy 2 for the answer before.");
    const answers = sessionId === null ? [] : answersOf(workspace, sessionId), wanted = answers[Number(words || 1) - 1];
    if (answers.length === 0) throw new Error("There is no answer to copy yet.");
    if (wanted === undefined) throw new Error(`This chat has ${answers.length} answer${answers.length === 1 ? "" : "s"}.`);
    const text = wordsOf(workspace, sessionId!, wanted.rows);
    if (text === null) throw new Error("AMC cannot read this answer. Is this folder locked? amc vault unlock opens it.");
    if (escapeTerminalControls(text.replace(/[\n\t]/g, "")) !== text.replace(/[\n\t]/g, "")) say("This answer holds signs that a screen does not show. Look at what you paste before you run it.");
    const done = copyText(text), lines = text.trimEnd().split("\n").length;
    if (done === "no-way") throw new Error("AMC found no program here that can copy.");
    if (done === "too-long") throw new Error("AMC found no program here that can copy, and this answer is too long for the terminal. /export writes the chat into a page.");
    say(done === "copied" ? `Copied: ${lines} line${lines === 1 ? "" : "s"}, as the AI wrote ${lines === 1 ? "it" : "them"}.`
      : "AMC gave the answer to your terminal to copy. Some terminals do not take it. Then /export writes the chat into a page.");
  }
};
