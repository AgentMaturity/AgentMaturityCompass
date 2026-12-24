// Another AI answers by itself, because the person ticked its company in the settings (ai.fallback). AMC decides who it is
// and checks the failure, the order, the ticks and the rules (src/studio/chatNext.ts). This file holds what only the page knows.
import { companyOf, known, nameOf, onThisComputer } from "./ais.js";

/**
 * Whether the page goes on without a press. Only right after an answer that this window asked for and saw fail: a chat of
 * last week must not go to another company because somebody opened it.
 * @param {{ next: { provider: string, model: string, takesOver?: number }, view: object, askedHere: boolean, leaves: boolean }} at
 *   view: what flow.js makes of the state. leaves: the words would leave this computer for the first time
 */
export function takesOver({ next, view, askedHere, leaves }) {
  const { fail, turns, two, readOnly } = view;
  return next.takesOver !== undefined && next.takesOver === turns.at(-1)?.n && Boolean(fail?.live) && askedHere && !leaves && !two && !readOnly;
}

const CHOSE = "You chose this in Settings.";
/** While it happens. */
export const takingOver = ({ ai, next }) => `${nameOf(ai)} did not answer, so ${nameOf(known(next))} answers now. ${CHOSE}`;

/** Between the question and the answer, also after a week: who did not answer, and who got the chat. null: nothing of that kind happened here. */
export function tookOver(task, turn, index) {
  if (!task?.tookOver || task.tookOver.message !== turn.n) return null;
  const ai = known(turn.provider ? turn : task);
  const got = index === 0 || onThisComputer(ai) ? "" : ` ${companyOf(ai)} got the chat up to this point.`;
  return `${nameOf(known(task.tookOver))} did not answer, so ${nameOf(ai)} did.${got} ${CHOSE}`;
}
