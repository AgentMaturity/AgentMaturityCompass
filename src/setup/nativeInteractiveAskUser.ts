import type { ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { escapeTerminalControls, needOf, signAskUserAnswer, type Need, type AskUserAnswerer, type AskUserItem, type AskUserQuestion, type AskUserQuestionRecord, type SignedAskUserAnswer } from "../tools/builtin/askUserTool.js";
import { readSignedRecord, sessionRecordDir } from "../tools/builtin/nativeToolBreadth/signedSessionRecords.js";
import { signNeed, staysOffHere } from "../rules/alwaysHere.js";
import { ListRefusal } from "../rules/listChange.js";
import { ownSentence } from "../utils/terminalMarkdown.js";

/**
 * `ask_user` in native chat (DXC-24).
 *
 * Each chat turn runs `agent-loop run` as a child. The child's answerer sends
 * the question's id over the dedicated Node IPC channel and waits; the chat
 * parent re-reads the question from the child's MONITOR-signed record (never
 * from the IPC payload), asks on the terminal, and signs what the person typed
 * with the workspace AUDITOR key through `signAskUserAnswer`. The tool then
 * verifies that signature and binding itself, so nothing the IPC carries is
 * trusted on its own. A blank answer, a cancelled turn or a lost channel is no
 * answer, and the call fails.
 */

const ASKED = "amc/native-ask-user";
const ANSWERED = "amc/native-ask-user-answer";
const CANCELLED = "amc/native-ask-user-cancel";
const QUESTION_ID = /^q_[0-9a-f-]{36}$/;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

interface Asked { readonly type: typeof ASKED; readonly v: 1; readonly sessionId: string; readonly questionId: string }

/** One versioned IPC frame of the given type, or null. Shared with the steer frames (src/agent/steerIpc.ts). */
export function ipcFrame(value: unknown, type: string): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && (value as { type?: unknown }).type === type && (value as { v?: unknown }).v === 1
    ? value as Record<string, unknown> : null;
}

/** Child side: relay the question id to the chat parent and await its signed answer. */
export function ipcAskUserAnswerer(): AskUserAnswerer {
  return (question, signal) => new Promise<SignedAskUserAnswer | null>((resolveAnswer, rejectAnswer) => {
    if (typeof process.send !== "function" || !process.connected) {
      rejectAnswer(new Error("the native chat parent is not connected")); return;
    }
    const cleanup = (): void => {
      process.removeListener("message", onMessage);
      process.removeListener("disconnect", onDisconnect);
      signal.removeEventListener("abort", onAbort);
    };
    const onMessage = (value: unknown): void => {
      const reply = ipcFrame(value, ANSWERED);
      if (reply?.questionId !== question.questionId) return;
      cleanup();
      resolveAnswer((reply.answer ?? null) as SignedAskUserAnswer | null);
    };
    const onDisconnect = (): void => { cleanup(); rejectAnswer(new Error("the native chat parent disconnected")); };
    const onAbort = (): void => {
      cleanup();
      try { process.send?.({ type: CANCELLED, v: 1, questionId: question.questionId }); } catch { /* the parent is gone either way */ }
      resolveAnswer(null);
    };
    process.on("message", onMessage);
    process.once("disconnect", onDisconnect);
    signal.addEventListener("abort", onAbort, { once: true });
    const asked: Asked = { type: ASKED, v: 1, sessionId: question.sessionId, questionId: question.questionId };
    process.send(asked, (error) => { if (error) { cleanup(); rejectAnswer(new Error("could not deliver the question to native chat")); } });
  });
}

/**
 * Read typed input as one question's selections, or null when it does not fit.
 * Numbers pick offered choices; with allowOther any other text is kept as typed;
 * multiSelect splits on commas.
 */
export function parseAskUserInput(item: AskUserItem, typed: string): string[] | null {
  const text = typed.trim();
  if (text.length === 0) return null;
  const tokens = item.multiSelect ? text.split(",").map((one) => one.trim()).filter((one) => one.length > 0) : [text];
  const selected: string[] = [];
  for (const token of tokens) {
    const index = /^[0-9]+$/.test(token) ? Number(token) - 1 : -1;
    const choice = item.choices?.[index] ?? item.choices?.find((one) => one === token);
    if (choice !== undefined) selected.push(choice);
    else if (item.choices === null || item.allowOther) selected.push(token);
    else return null;
  }
  return selected.length > 0 && new Set(selected).size === selected.length ? selected : null;
}

export interface NativeAskUserPromptOptions {
  readonly child: ChildProcess;
  readonly workspace: string;
  readonly question: (prompt: string, signal?: AbortSignal) => Promise<string | null>;
  /** Comes back when the person does not type anything else. */
  readonly ready?: (signal: AbortSignal) => Promise<void>;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
  /** Opens the vault in this process before something is signed, when the chat holds its passphrase. */
  readonly unlockVault?: () => void;
  /** What the AI needed is open now, and the next message can use it: these words stand ready in the box. */
  readonly opened?: (words: string) => void;
}

/** Parent side: answer the child's signed questions on the terminal, one at a time. */
export function createNativeInteractiveAskUser(options: NativeAskUserPromptOptions): { close(): void } {
  const workspace = resolve(options.workspace);
  const aborts = new Map<string, AbortController>();
  let closed = false;
  let queue = Promise.resolve();
  const reply = (questionId: string, answer: SignedAskUserAnswer | null): void => {
    if (!options.child.connected) return;
    try { options.child.send({ type: ANSWERED, v: 1, questionId, answer }); } catch { /* the tool fails on its own timeout or close */ }
  };
  /** The AI needs a command, a web page or a folder that is closed: one key brings the paper that the page signs too. Returns what the AI reads. */
  const openForIt = async (need: Need, { command, page, folder, question: reason }: AskUserItem, agent: string, signal: AbortSignal): Promise<string> => {
    const about = need === "folder" ? { wants: "The AI wants to read files in a folder outside this one. That folder is closed.", no: "The folder stays closed. Go on without it.", key: "f opens this folder for reading",
      done: "The folder is open. The AI can read there and change nothing.", next: "Go on: you can read in this folder now." }
      : need === "command" ? { wants: "The AI wants to run a command. Commands are off in this folder.", no: "Commands stay off. Go on without them.", key: "f lets agents run commands here",
      done: "Commands are on. AMC asks you before each one.", next: "Go on: you can run commands now." }
      : { wants: "The AI wants to open a web page. Its site is closed in this folder.", no: "The site stays closed. Go on without this page.", key: "f opens this site for agents",
        done: "The site is open. AMC asks you before each page.", next: "Go on: you can open this page now." };
    options.log(about.wants);
    for (const line of (command ?? page ?? folder ?? "").split("\n")) options.log(`  ${escapeTerminalControls(line)}`);
    options.log(ownSentence(escapeTerminalControls(reason)));
    options.unlockVault?.();
    const needed = page !== undefined ? { page } : folder !== undefined ? { folder: { path: folder, agent } } : {}, stays = await staysOffHere(workspace, needed);
    if (stays !== null) { options.log(ownSentence(stays)); return `${about.no} ${stays}`; }
    if ((await options.question(`${about.key}, Enter goes on without it: `, signal))?.trim().toLowerCase() !== "f") return about.no;
    let looks = false;
    try {
      const choose = async (text: string): Promise<string> => (await options.question(text, signal))?.trim().toLowerCase() ?? "";
      const signed = await signNeed(workspace, needed, (line) => options.log(ownSentence(line)), async (text) => /^y(es)?$/.test(await choose(`${text} (y/N) `)), choose);
      if (signed === false) return about.no;
      looks = signed === "looking";
    } catch (error) {
      options.error(error instanceof ListRefusal ? error.message : "AMC could not sign this, and nothing changed.");
      return error instanceof ListRefusal && error.code === "CHANGE_STOPPED" ? "The change stopped half-way.\nEnd this answer now with one short sentence." : about.no;
    }
    options.log(`${looks ? "Commands are on. Those that only look run by themselves, and AMC asks you before each other one." : about.done} Press Enter to go on.`);
    options.opened?.(about.next);
    // The step line shows the person the first line. The second one is for the AI.
    return "The person opened it.\nIt counts from the next message on. End this answer now with one short sentence.";
  };
  const ask = async (asked: Asked, signal: AbortSignal): Promise<SignedAskUserAnswer | null> => {
    const file = readSignedRecord<AskUserQuestionRecord>(workspace, join(sessionRecordDir(workspace, asked.sessionId), "ask-user", `${asked.questionId}.question.json`), "monitor");
    if (!file || file.record.kind !== "amc.native.ask_user.question" || file.record.questionId !== asked.questionId || file.record.sessionId !== asked.sessionId) {
      throw new Error("the question has no matching signed record");
    }
    const question: AskUserQuestion = { ...file.record, questionSha256: file.digestSha256 };
    await options.ready?.(signal);
    if (closed || signal.aborted) return null;
    const [needed] = question.questions as [AskUserItem], need = needOf(needed);
    if (need !== undefined) return signAskUserAnswer(workspace, question, [[await openForIt(need, needed, question.agentId, signal)]], "native-chat-terminal");
    options.log("The AI asks you:");
    const answers: string[][] = [];
    for (const [index, item] of question.questions.entries()) {
      // Escaped again here: the signed record is the tool's, but the terminal must never interpret what the model wrote.
      options.log(ownSentence(`${question.questions.length === 1 ? "" : `${index + 1}/${question.questions.length} `}${escapeTerminalControls(item.question)}`));
      item.choices?.forEach((choice, at) => options.log(`  ${at + 1}. ${escapeTerminalControls(choice)}`));
      const hint = item.choices === null ? "your answer" : `${item.multiSelect ? "numbers separated by commas" : "a number"}${item.allowOther ? " or your own text" : ""}`;
      for (;;) {
        const typed = await options.question(`Answer with ${hint} (Enter alone gives no answer): `, signal);
        if (typed === null || typed.trim().length === 0) return null;
        const selected = parseAskUserInput(item, typed);
        if (selected) { answers.push(selected); break; }
        options.error("That does not match the offered choices; try again.");
      }
    }
    return signAskUserAnswer(workspace, question, answers, "native-chat-terminal");
  };
  const onMessage = (value: unknown): void => {
    if (closed) return;
    const cancel = ipcFrame(value, CANCELLED);
    if (cancel) { aborts.get(String(cancel.questionId))?.abort(); return; }
    const asked = ipcFrame(value, ASKED) as Asked | null;
    if (!asked) return;
    if (typeof asked.questionId !== "string" || !QUESTION_ID.test(asked.questionId) || typeof asked.sessionId !== "string" || !SESSION_ID.test(asked.sessionId)) {
      options.error("ask_user IPC named an invalid question; no answer was given."); return;
    }
    if (aborts.has(asked.questionId) || aborts.size >= 8) { reply(asked.questionId, null); return; }
    const controller = new AbortController();
    aborts.set(asked.questionId, controller);
    queue = queue.then(() => ask(asked, controller.signal)).then(
      (answer) => { if (!answer) options.log("The AI goes on without your answer."); reply(asked.questionId, closed ? null : answer); },
      (error: unknown) => { options.error(`AMC could not take this question: ${error instanceof Error ? error.message : "it is not there any more"}. The AI goes on without your answer.`); reply(asked.questionId, null); }
    ).finally(() => { aborts.delete(asked.questionId); });
  };
  options.child.on("message", onMessage);
  return {
    close: () => {
      if (closed) return;
      closed = true;
      options.child.removeListener("message", onMessage);
      for (const controller of aborts.values()) controller.abort();
    }
  };
}
