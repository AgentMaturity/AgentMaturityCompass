/**
 * "Do this every time?" AMC learns from presses only: a closed list of buttons, each with one sentence that stands in this
 * file. No AI writes it and no message is read. AMC notes in which chats a button was pressed and asks once. The question
 * waits on the page until the person answers it, and the answer is final until they delete everything.
 */
import { isSupportedLocale, localeMetadata } from "../i18n/i18nFramework.js";
import { changeChoices } from "./aboutYouChoices.js";
import { aiName, isKnownAi, mainAi } from "./aboutYouCompanies.js";
import { addLines, keptText, newNumber } from "./aboutYouLines.js";
import { AboutYouError, type AboutYou, type AboutYouKind, type AboutYouLine, type WorkKind } from "./aboutYouStore.js";

const ANSWERS: Readonly<Record<string, readonly [line: string, seen: string]>> = {
  shorter: ["Short answers first.", "You pressed Shorter"],
  simpler: ["Simple words, no expert words.", "You pressed Simpler"],
  steps: ["Steps when I ask how to do something.", "You pressed As steps"],
  table: ["A table when there are several things to compare.", "You asked for a table"]
};
const WORK: Readonly<Record<WorkKind, string>> = {
  write: "For texts", research: "To read and explain", code: "For code", data: "For tables and numbers", plan: "For plans"
};
/** The line that says which AI a person wants first for one kind of work. */
export const workLine = (work: WorkKind, ai: string): string => `${WORK[work]}, ask ${aiName(ai)} first.`;
const CHATS = ["one chat", "two chats", "three chats"];
/** Enough to know a chat again and to count. */
const MOST = 50;

interface Habit {
  /** The name AMC counts under. Each sentence has one, so a no to a sentence is a no for good. */
  readonly signal: string;
  readonly kind: AboutYouKind;
  /** The line AMC proposes. */
  readonly text: string;
  /** What the person did. "in two chats" follows. */
  readonly seen: string;
  /** AMC asks with this chat. */
  readonly after: number;
  readonly choice?: { readonly work: WorkKind; readonly ai: string };
}

function habitOf(pressed: string): Habit | null {
  const [, answers, language, work, provider] = /^(?:answers\.([a-z]+)|language\.([a-z]+)|work\.([a-z]+)\.([a-z0-9-]+))$/.exec(pressed) ?? [];
  if (answers !== undefined && Object.hasOwn(ANSWERS, answers)) {
    const [text, seen] = ANSWERS[answers]!;
    return { signal: pressed, kind: "answers", text, seen, after: 2 };
  }
  if (language !== undefined && isSupportedLocale(language)) {
    const { name } = localeMetadata[language];
    return { signal: pressed, kind: "language", text: `Answer in ${name}.`, seen: `You asked for ${name}`, after: 2 };
  }
  if (work !== undefined && provider !== undefined && Object.hasOwn(WORK, work) && isKnownAi(provider)) {
    const kind = work as WorkKind, ai = mainAi(provider);
    return { signal: `work.${kind}.${ai}`, kind: "tools", text: workLine(kind, ai), seen: `You took ${aiName(ai)}'s answer`, after: 3, choice: { work: kind, ai } };
  }
  return null;
}

const seenIn = (habit: Habit, chats: number): string => `${habit.seen} in ${CHATS[chats - 1] ?? `${chats} chats`}`;

/** Where a line came from that AMC asked for, as a sentence. */
export function becauseOf(because: AboutYouLine["because"]): string | null {
  const habit = because === null ? null : habitOf(because.signal);
  return habit === null ? null : `${seenIn(habit, because!.chats)} and said yes.`;
}

export interface NoticedView {
  readonly signal: string;
  /** Presses, and the number of chats they were in. */
  readonly count: number;
  readonly chats: number;
  readonly kind: AboutYouKind;
  /** The line AMC would propose, and why. */
  readonly text: string;
  readonly because: string;
  /** The number of the question that waits for an answer. */
  readonly ask: string;
}

/** What AMC asks about now. A press without a question is left out, because nobody could answer it on the page. */
export function noticedNow(value: AboutYou): readonly NoticedView[] {
  return Object.entries(value.noticed).flatMap(([signal, { count, chats }]) => {
    const habit = habitOf(signal), ask = value.asked.find(one => one.signal === signal)?.id;
    return habit === null || ask === undefined ? [] : [{ signal, count, chats: chats.length, kind: habit.kind, text: habit.text,
      because: `${seenIn(habit, chats.length)}.`, ask }];
  });
}

export interface Press {
  readonly signal: string;
  /** The number of the chat, the same one when the chat goes on as a new record. */
  readonly chat: string;
  /** The AI that answered there, and its model. */
  readonly provider: string;
  readonly model: string | null;
}
export interface Ask { readonly id: string; readonly kind: AboutYouKind; readonly text: string; readonly chats: number }

/** Refuses a button AMC does not know, and a choice of an AI that did not give the answer. */
export function assertPress({ signal, provider }: Press): void {
  const habit = habitOf(signal);
  if (habit === null || (habit.choice !== undefined && habit.choice.ai !== mainAi(provider))) {
    throw new AboutYouError("INPUT_INVALID", 400, "AMC does not know this button, or another AI gave this answer. Nothing was counted.");
  }
}

/** Counts one press, until AMC has asked. Nothing is counted while the person paused AMC here or switched the counting off. `ask` is the question when it is time to ask it. */
export function countPress(value: AboutYou, { signal: pressed, chat, provider, model }: Press): { readonly value: AboutYou; readonly ask: Ask | null } {
  const habit = habitOf(pressed), quiet = { value, ask: null };
  if (habit === null || !value.on || value.notice === false || value.lines.some(line => line.text === habit.text)) return quiet;
  const { signal } = habit;
  if (value.answered[signal] !== undefined || value.asked.some(one => one.signal === signal)) return quiet;
  if (habit.choice !== undefined && (model === null || mainAi(value.work[habit.choice.work]?.provider ?? "") === habit.choice.ai)) return quiet;
  const { count, chats: before } = value.noticed[signal] ?? { count: 0, chats: [] };
  const chats = before.includes(chat) ? before : [...before, chat].slice(-MOST);
  const counted = { ...value, noticed: { ...value.noticed, [signal]: { count: count + 1, chats } } };
  if (chats.length < habit.after || value.asked.some(one => one.chat === chat)) return { value: counted, ask: null };
  const id = newNumber();
  return {
    value: { ...counted, asked: [...value.asked, { id, signal, chat, ...(habit.choice === undefined || model === null ? {} : { ai: { provider, model } }) }].slice(-MOST) },
    ask: { id, kind: habit.kind, text: habit.text, chats: chats.length }
  };
}

export type Answer = { readonly answer: "yes"; /** The person's own words in place of the proposal. */ readonly text?: string } | { readonly answer: "no" };

/** Settles a question. What AMC counted for it goes; a yes leaves a line that says where it came from. */
export function answerAsk(value: AboutYou, id: string, reply: Answer): AboutYou {
  const question = value.asked.find(one => one.id === id), habit = question === undefined ? null : habitOf(question.signal);
  if (question === undefined || habit === null) throw new AboutYouError("ASK_NOT_FOUND", 404, "This question is not there any more. Open the page again.");
  const { signal, ai: choice } = question, { [signal]: seen, ...noticed } = value.noticed;
  if (value.answered[signal] !== undefined) throw new AboutYouError("ASK_ANSWERED", 409, "You already answered this question.");
  const settled = { ...value, noticed, answered: { ...value.answered, [signal]: reply.answer } };
  if (reply.answer === "no") return settled;
  const text = keptText(reply.text ?? habit.text);
  const add = (to: AboutYou): AboutYou => addLines(to, [{ kind: habit.kind, text }], "asked", { because: { signal, chats: seen?.chats.length ?? 1 } });
  // AMC knows what its own sentence means. In other words it is a wish for the AI and chooses nothing.
  if (habit.choice === undefined || choice === undefined || text !== habit.text) return add(settled);
  const { work } = habit.choice, next = add(changeChoices(settled, { work: { [work]: choice } }));
  return { ...next, work: { ...next.work, [work]: { ...choice, line: next.lines.find(line => line.text === text)!.id } } };
}
