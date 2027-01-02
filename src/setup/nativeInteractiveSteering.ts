import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { nativeFailureGuidance } from "../agent/nativeFailureGuidance.js";
import { CHAT_STEER_FRAME, CHAT_STEER_READY_FRAME, CHAT_STEER_RESULT_FRAME } from "../agent/steerIpc.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { firstWords, type WaitingMessage } from "./nativeChatWaiting.js";
import { ipcFrame } from "./nativeInteractiveAskUser.js";

/** The sentences of AMC for words that a hook refused. What the hook itself said never comes this way. */
const BY_A_HOOK = (["AMC_PROMPT_HOOK_UNTRUSTED", "AMC_PROMPT_HOOK_REFUSED"] as const).map(code => nativeFailureGuidance(code).summary);
/** An answer of the engine that comes sooner than this is said alone. */
const ANSWER_MS = 300;

interface ChatSteeringOptions {
  readonly child: ChildProcess;
  readonly workspace: string;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
  /** The AI did not get this message, so it can be sent again. `why` is a sentence for the person, or nothing. */
  readonly missed: (message: WaitingMessage, why?: string) => void;
  /** A hook of the folder refused these words, so they do not wait to be refused again. */
  readonly refused: (message: WaitingMessage, why: string) => void;
}

export interface ChatSteering {
  /** Gives the AI these words before its next step. */
  readonly say: (message: WaitingMessage) => void;
  readonly close: () => void;
}

/** Hands messages of the person to the running program over its private channel, and says what became of them. */
export function createNativeInteractiveSteering({ child, workspace, log, error, missed, refused }: ChatSteeringOptions): ChatSteering {
  const pending = new Map<string, { readonly message: WaitingMessage; readonly said: NodeJS.Timeout }>();
  let ready = false;
  const settle = (id: string): WaitingMessage | undefined => {
    const sent = pending.get(id);
    clearTimeout(sent?.said);
    pending.delete(id);
    return sent?.message;
  };
  // The AI may have got it, so AMC does not send it a second time.
  const unknown = (message: WaitingMessage) => { error(`AMC cannot tell whether the AI got this: "${firstWords(message)}". /inspect shows what is recorded.`); };
  const onMessage = (value: unknown) => {
    if (ipcFrame(value, CHAT_STEER_READY_FRAME)) { ready = true; return; }
    const frame = ipcFrame(value, CHAT_STEER_RESULT_FRAME);
    const message = typeof frame?.clientRequestId === "string" ? settle(frame.clientRequestId) : undefined;
    if (message === undefined) return;
    const result = frame!.result as { status?: unknown; turn?: unknown; requestEventId?: unknown; reason?: unknown } | null | undefined;
    if (result?.status === "consumed" && Number.isSafeInteger(result.turn) && typeof result.requestEventId === "string") log(`The AI got this: ${firstWords(message)}`);
    else if (result?.status === "refused" && BY_A_HOOK.some(sentence => sentence === result.reason)) refused(message, String(result.reason));
    else if ((result?.status === "refused" || result?.status === "not-consumed") && typeof result.reason === "string") {
      missed(message, /\bwithin \d+ ?[KM]i?B\b/.test(result.reason) ? "This is too long to say in between." : undefined);
    } else unknown(message);
  };
  child.on("message", onMessage);
  return {
    say: message => {
      if (!interactiveOperator({ workspace }).ok) { missed(message, "Only the person at this terminal can say something while the AI works."); return; }
      // The program is still starting, or it has its answer already.
      if (!child.connected || !ready) { missed(message); return; }
      const clientRequestId = randomUUID();
      const failed = () => { const lost = settle(clientRequestId); if (lost !== undefined) unknown(lost); };
      pending.set(clientRequestId, { message, said: setTimeout(() => { log("The AI reads this before its next step."); }, ANSWER_MS) });
      try { child.send({ type: CHAT_STEER_FRAME, v: 1, clientRequestId, text: message.whole(message.typed) }, failure => { if (failure) failed(); }); }
      catch { failed(); }
    },
    close: () => {
      child.removeListener("message", onMessage);
      for (const id of [...pending.keys()]) unknown(settle(id)!);
    }
  };
}
