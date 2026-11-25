import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Interface } from "node:readline";
import { CHAT_STEER_FRAME, CHAT_STEER_READY_FRAME, CHAT_STEER_RESULT_FRAME } from "../agent/steerIpc.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { ipcFrame } from "./nativeInteractiveAskUser.js";

interface ChatSteeringOptions {
  readonly child: ChildProcess;
  readonly terminal: Interface;
  readonly workspace: string;
  readonly answeringQuestion: () => boolean;
  readonly cancelling: () => boolean;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** Listen to the live child's private IPC and to lines outside readline questions. */
export function createNativeInteractiveSteering(options: ChatSteeringOptions): () => void {
  const { child, terminal, workspace, answeringQuestion, cancelling, log, error } = options;
  const pending = new Set<string>();
  let ready = false;
  const onMessage = (value: unknown) => {
    if (ipcFrame(value, CHAT_STEER_READY_FRAME)) { ready = true; return; }
    const frame = ipcFrame(value, CHAT_STEER_RESULT_FRAME);
    if (typeof frame?.clientRequestId !== "string" || !pending.has(frame.clientRequestId)) return;
    const result = frame.result as { status?: unknown; turn?: unknown; requestEventId?: unknown; reason?: unknown } | null | undefined;
    if (result?.status === "consumed" && Number.isSafeInteger(result.turn) && typeof result.requestEventId === "string") {
      log(`Steering reached a model request in turn ${result.turn}.`);
    } else if ((result?.status === "refused" || result?.status === "not-consumed") && typeof result.reason === "string") {
      error(`Steering was ${result.status === "refused" ? "refused" : "not consumed"}. ${oneLineText(result.reason, 600)}`);
    } else {
      error("Steering outcome unavailable. The task returned an invalid result.");
    }
    pending.delete(frame.clientRequestId);
  };
  const onLine = (line: string) => {
    if (answeringQuestion() || !/^\/steer(?:[ \t]|$)/.test(line)) return;
    if (cancelling()) { error("The task is cancelling. Steering was not sent."); return; }
    if (!interactiveOperator({ workspace }).ok) { error("Steering is available only to the terminal operator."); return; }
    if (!child.connected) { error("The task's steering channel is closed."); return; }
    if (!ready) { error("The task is still starting. Try /steer again once it is ready."); return; }
    const clientRequestId = randomUUID();
    pending.add(clientRequestId);
    const sendFailed = () => {
      if (pending.delete(clientRequestId)) error("Steering outcome unavailable. The task's channel could not confirm delivery.");
    };
    try {
      child.send({ type: CHAT_STEER_FRAME, v: 1, clientRequestId, text: line.slice("/steer ".length) }, failure => { if (failure) sendFailed(); });
    } catch { sendFailed(); }
  };
  child.on("message", onMessage);
  terminal.on("line", onLine);
  return () => {
    terminal.removeListener("line", onLine);
    child.removeListener("message", onMessage);
    if (pending.size > 0) error("Steering outcome unavailable. The task closed before confirming delivery. Use /inspect to see the session record.");
    pending.clear();
  };
}
