import { COMMITTED_CURSOR_START, projectCommittedTail, type CommittedCursor } from "./acp/acpCommittedStream.js";
import { evidenceWithOpenedMetadata } from "./ledger/encryption/ledgerCipher.js";
import { readNativeSessionEvents } from "./session/readNativeSessionEvents.js";
import { createStepReader, LIVE_STEP, type StepFrame } from "./setup/nativeChatSteps.js";
import type { EvidenceEvent } from "./types.js";

/**
 * The steps of an answer for the terminal chat that asked for it. They come from the signed record, never from the program's
 * own knowledge: a step is sent once its row is written and checked. When a row cannot be checked, the view of the steps
 * ends and the answer goes on.
 */
interface LiveSteps {
  /** The AI thinks. What it thought comes later, from its signed row. */
  readonly thinking: () => void;
  /** The words of the AI begin: the steps before them go first, and no step stands inside them. */
  readonly words: (on: boolean) => void;
  readonly stop: () => void;
}
const EVERY_MS = 150;
let running: LiveSteps | null = null;

/** For the program that prints the words of the AI: they begin, or they ended. */
export function liveWords(on: boolean): void { running?.words(on); }
export function liveThinking(): void { running?.thinking(); }

export function startLiveSteps(chat: { readonly sessionId: string; readEvents(): readonly EvidenceEvent[] }, workspace = process.cwd(),
  write: (line: string) => void = line => { process.stderr.write(line); }): () => void {
  const reader = createStepReader(workspace);
  let cursor: CommittedCursor = COMMITTED_CURSOR_START, lost = false, words = false;
  const send = (frame: StepFrame) => { write(`${LIVE_STEP}${JSON.stringify(frame)}\n`); };
  const look = (rows: () => readonly EvidenceEvent[], emit = true): void => {
    if (lost || words) return;
    try {
      const events = rows(), from = cursor.projected;
      if (events.length === from) return;
      const project = (includeCurrentPlans: boolean) => projectCommittedTail({ workspace, sessionId: chat.sessionId, events, cursor, emit, includeCurrentPlans, includeThoughts: true });
      let tail: ReturnType<typeof project>;
      // The list may have changed again since its row was written. Then it comes with its next row.
      try { tail = project(true); } catch { tail = project(false); }
      cursor = tail.cursor;
      if (!emit) return;
      const updates = new Map(tail.updates.map(one => [one.eventId, one.update]));
      for (const row of events.slice(from)) {
        const update = updates.get(row.id), step = reader.read(evidenceWithOpenedMetadata(workspace, row));
        if (update?.sessionUpdate === "plan") {
          const kept = (update._meta as { "dev.agentmaturity.amc": { listKind: "todo" | "plan"; sourceStatuses: string[] } })["dev.agentmaturity.amc"];
          send({ kind: "list", name: kept.listKind, items: (update.entries as { content: string }[]).map((one, at) => ({ text: one.content, status: kept.sourceStatuses[at]! })) });
        } else if (update !== undefined && step !== null) send(step);
      }
    } catch { lost = true; send({ kind: "lost" }); }
  };
  // What was there before belongs to earlier answers.
  look(() => chat.readEvents(), false);
  send({ kind: "chat", sessionId: chat.sessionId });
  const timer = setInterval(() => { look(() => chat.readEvents()); }, EVERY_MS);
  timer.unref();
  const mine: LiveSteps = {
    thinking: () => { if (!lost && !words) { look(() => chat.readEvents()); send({ kind: "thinking" }); } },
    words: on => { if (on && !words) look(() => chat.readEvents()); words = on; },
    stop: () => {
      clearInterval(timer);
      if (running === mine) running = null;
      // The record is closed by now, so the last rows come from the store.
      look(() => readNativeSessionEvents(workspace, chat.sessionId));
    }
  };
  running = mine;
  return mine.stop;
}
