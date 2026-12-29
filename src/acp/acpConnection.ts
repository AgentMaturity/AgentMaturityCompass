import { BUSY_AT_START, busyWords, RECORDS_BUSY, recordsBusy } from "../ledger/recordsBusy.js";
import { NdjsonFramer } from "../wire/ndjsonFraming.js";
import { parseWireObject } from "../wire/wireJson.js";
import {
  acpFailure,
  acpNotification,
  acpRequest,
  acpResult,
  classifyAcpMessage,
  type AcpErrorObject,
  type AcpId
} from "./acpEnvelope.js";
import { EgressBlocked } from "../residency/checkEgress.js";
import { isLlmError } from "../llm/llmFailure.js";
import { TrustListError } from "../trust/trustList.js";
import { NEVER_CLOSED_FINDING, NEVER_CLOSED_NEXT_STEP, startRefusalFinding, TRUST_LIST_NEXT_STEP } from "../session/startRefusal.js";
import { ACP_ERROR, AcpFailure } from "./acpErrors.js";

/**
 * A bidirectional ACP peer over a byte stream (plan P7.1a).
 *
 * THE ONE RULE: NOTHING ON THE READ PATH IS AWAITED. `ingest` is synchronous and
 * returns void; a request handler is LAUNCHED, never awaited. This is not a
 * performance choice, it is the difference between working and deadlocking.
 *
 * ACP lets a client send `session/cancel` while `session/prompt` is still
 * running -- indeed that is the only way to stop a turn. If reading the next
 * message waited on the current handler, the cancel could not arrive until the
 * prompt it cancels had finished, which is never. The naive fix (make `ingest`
 * async and await it) looks correct and does not fix it: awaiting inside a
 * `data` listener does not stop Node reading, but a prompt and a later cancel
 * that arrive in ONE pipe read would still be parsed in sequence, so the cancel
 * would not even be seen until the prompt resolved. Both failures are
 * load-dependent and invisible to a single-message test.
 *
 * EXACTLY ONCE, BY HAND. A dispatcher that answers each line as it reads it gets
 * one-reply-per-request for free (`../wire/wireDispatcher.ts` does). Once a
 * handler is launched rather than awaited it can settle from more than one place
 * -- resolve, throw, or be cancelled -- so the guarantee has to be rebuilt: an
 * id is recorded when the request is accepted and cleared when it is answered,
 * and a second answer is dropped rather than written.
 *
 * OUTBOUND REQUESTS (WP40: `_amc/ask_user`). Ids are minted here as `amc-<n>`,
 * so they never collide with the client's. A response settles the one waiting
 * request and is dropped from the table, so a second response to the same id
 * is ignored; a response to an id nothing is waiting for is IGNORED, never
 * answered: answering a response is how two peers get into a loop. An aborted
 * request stops waiting and ignores a late answer; an unusable or closed
 * connection rejects every waiting request.
 */

/** Where the frames go. Injected so the connection owns no transport. */
export type AcpSink = (frame: Buffer) => void;

export interface AcpHandlers {
  /** Answers a request. Throwing produces an error response. */
  readonly request: (method: string, params: unknown, signal: AbortSignal, id: AcpId) => Promise<unknown>;
  /** Handles a notification. Must be synchronous and must not throw usefully. */
  readonly notification: (method: string, params: unknown) => void;
}

export interface AcpConnectionInit {
  readonly write: AcpSink;
  readonly handlers: AcpHandlers;
  /** The longest frame the client may send. Without it: MAX_WIRE_LINE_BYTES. */
  readonly inputBytes?: number;
  /** Diagnostics. Never the peer's bytes -- they can forge lines in a log. */
  readonly log?: (message: string) => void;
  /** Called once when the stream becomes unusable. */
  readonly onUnusable?: (reason: string) => void;
}

interface InFlight {
  answered: boolean;
  readonly controller: AbortController;
}

export interface AcpConnection {
  /** Feed bytes. Synchronous, and never throws. */
  ingest(chunk: Buffer): void;
  /** Send a notification to the client. */
  notify(method: string, params: unknown): void;
  /**
   * Ask the client; resolves with its result, rejects with its error, on abort, or when the stream fails. With
   * `announceCancel`, an abort also sends `$/cancel_request` for it, so the client can close its own dialog.
   */
  request(method: string, params: unknown, signal?: AbortSignal, options?: { readonly announceCancel?: boolean }): Promise<unknown>;
  /** Abort the in-flight request with this id, if there is one. */
  abortInbound(id: AcpId): boolean;
  /** Whether a request with this id is still running. */
  isInFlight(id: AcpId): boolean;
  /** End the read side; a truncated final record is an explicit transport fault. */
  end(): void;
  /** Stop accepting and emitting. */
  close(): void;
}

export function createAcpConnection(init: AcpConnectionInit): AcpConnection {
  const framer = new NdjsonFramer(init.inputBytes);
  const inbound = new Map<string, InFlight>();
  const outbound = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
  let nextOutbound = 0;
  const log = init.log ?? ((): void => undefined);
  let usable = true;
  let ended = false;

  const diagnostic = (message: string): void => {
    try { log(message.replace(/[\r\n\u2028\u2029]/g, " ")); } catch { /* diagnostics cannot break cancellation */ }
  };

  // Ids are compared as strings so that the number 1 and the string "1" cannot
  // collide in the table while still being echoed back with their own type.
  const key = (id: AcpId): string => `${typeof id}:${String(id)}`;

  const unusable = (reason: string): void => {
    if (!usable) return;
    usable = false;
    for (const entry of inbound.values()) entry.controller.abort();
    inbound.clear();
    rejectOutbound("the ACP connection became unusable");
    diagnostic(reason);
    try { init.onUnusable?.(reason); } catch { diagnostic("ACP unusable callback failed"); }
  };

  const write = (frame: Buffer): void => {
    if (!usable) throw new Error("ACP connection is unusable; no output was delivered.");
    try { init.write(frame); }
    catch {
      unusable("ACP output transport failed; no further messages will be accepted");
      throw new Error("ACP output transport failed.");
    }
  };

  const settle = (id: AcpId, outcome: { result: unknown } | { error: AcpErrorObject }): void => {
    const entry = inbound.get(key(id));
    if (!entry || entry.answered) {
      // Dropped rather than written. Two answers to one id is a protocol
      // violation by US, and the client would correlate the second to nothing.
      diagnostic("dropped a second answer for a settled request");
      return;
    }
    entry.answered = true;
    inbound.delete(key(id));
    if (!usable) return;
    try {
      let frame: Buffer;
      try { frame = "error" in outcome ? acpFailure(id, outcome.error) : acpResult(id, outcome.result); }
      catch {
        diagnostic("ACP handler produced an unserializable response");
        frame = acpFailure(id, { code: ACP_ERROR.internal, message: "the method produced an invalid response" });
      }
      write(frame);
    } catch { /* write latched the transport failure; never answer this id twice */ }
  };

  return {
    ingest(chunk: Buffer): void {
      if (!usable || ended) return;
      try {
        const framed = framer.push(chunk);

        for (const line of framed.lines) {
          if (!usable) return;
          const parsed = parseWireObject(line.bytes, line.ordinal);
          if (!parsed.ok) {
            // Byte-level faults are not addressed to a request and the stream may
            // be desynchronised, so nothing is written back.
            unusable(`unreadable message: ${parsed.reason}`);
            return;
          }
          route(parsed.value);
        }

        if (framed.refusal) unusable(`unframeable message: ${framed.refusal.reason}`);
      } catch { unusable("ACP inbound dispatch failed; the stream cannot safely continue"); }
    },

    request(method: string, params: unknown, signal?: AbortSignal, options?: { readonly announceCancel?: boolean }): Promise<unknown> {
      return new Promise((resolve, reject) => {
        if (!usable) { reject(new Error("the ACP connection is unusable")); return; }
        if (signal?.aborted) { reject(new Error("the request was cancelled")); return; }
        const id = `amc-${(nextOutbound += 1)}`;
        const done = (): void => { outbound.delete(key(id)); signal?.removeEventListener("abort", onAbort); };
        const onAbort = (): void => {
          done();
          // A late answer is ignored either way; the notice only lets a client that implements it close the dialog.
          if (options?.announceCancel && usable) { try { write(acpNotification("$/cancel_request", { requestId: id })); } catch { /* the stream failed; nothing is waiting */ } }
          reject(new Error("the request was cancelled"));
        };
        outbound.set(key(id), { resolve: (value) => { done(); resolve(value); }, reject: (error) => { done(); reject(error); } });
        signal?.addEventListener("abort", onAbort, { once: true });
        try { write(acpRequest(id, method, params)); } catch (error) { done(); reject(error instanceof Error ? error : new Error(String(error))); }
      });
    },

    notify(method: string, params: unknown): void {
      // A caller must retire its cursor as unusable if delivery fails. Silently
      // dropping a notification would convert transport loss into apparent success.
      write(acpNotification(method, params));
    },

    abortInbound(id: AcpId): boolean {
      const entry = inbound.get(key(id));
      if (!entry || entry.answered) return false;
      // The entry is deliberately NOT removed. The request must still be
      // answered -- a cancelled prompt returns `stopReason: "cancelled"`, and
      // dropping the id here would leave the client waiting forever.
      entry.controller.abort();
      return true;
    },

    isInFlight: (id: AcpId): boolean => {
      const entry = inbound.get(key(id));
      return entry !== undefined && !entry.answered;
    },

    end(): void {
      if (ended) return;
      ended = true;
      const tail = framer.end();
      if (tail.discardedBytes > 0) unusable(`ACP input ended with ${tail.discardedBytes} bytes of an incomplete record`);
    },

    close(): void {
      usable = false;
      ended = true;
      framer.end();
      for (const entry of inbound.values()) entry.controller.abort();
      inbound.clear();
      rejectOutbound("the ACP connection closed");
    }
  };

  function rejectOutbound(reason: string): void {
    for (const pending of [...outbound.values()]) pending.reject(new Error(reason));
  }

  function route(value: Record<string, unknown>): void {
    const message = classifyAcpMessage(value);

    switch (message.kind) {
      case "malformed": {
        // Answerable only if it carried a usable id. A malformed frame with no
        // id has nothing to address, and inventing one would be worse.
        if (message.id !== null) {
          if (inbound.has(key(message.id))) { duplicate(message.id); return; }
          write(acpFailure(message.id, {
            code: ACP_ERROR.invalidRequest,
            message: message.reason
          }));
        } else {
          diagnostic(`ignored a malformed message: ${message.reason}`);
        }
        return;
      }

      case "response":
      case "response-error": {
        const pending = outbound.get(key(message.id));
        // Unsolicited, late or repeated: ignored, never answered.
        if (!pending) { diagnostic("ignored an unsolicited response"); return; }
        if (message.kind === "response") pending.resolve(message.result);
        else pending.reject(new Error(`the client answered error ${message.error.code}`));
        return;
      }

      case "notification": {
        try {
          init.handlers.notification(message.method, message.params);
        } catch (error) {
          // A notification has no reply, so a throwing handler can only be
          // reported. Swallowing it silently would hide a real fault.
          diagnostic(`notification ${message.method} threw: ${messageOf(error)}`);
        }
        return;
      }

      case "request": {
        if (inbound.has(key(message.id))) {
          duplicate(message.id);
          return;
        }
        const entry: InFlight = { answered: false, controller: new AbortController() };
        inbound.set(key(message.id), entry);
        // Launched, NOT awaited. See the module note.
        const failed = (error: unknown): void => {
          // Logged HERE because this is the last place the real reason exists:
          // `toAcpError` deliberately drops an unplanned exception's message
          // before it reaches the peer, and its note said the detail went to
          // the log while nothing on this path logged anything. A missing
          // vault passphrase reached a client as "the method failed" with
          // zero bytes on stderr, which is undiagnosable from either side.
          if (!(error instanceof AcpFailure)) {
            diagnostic(`${message.method} failed: ${messageOf(error)}`);
          }
          settle(message.id, { error: toAcpError(error, message.method) });
        };
        // Invoke synchronously so the server can reserve a prompt before a cancel
        // in this same read. Catch synchronous throws as well as promise rejection.
        try {
          void Promise.resolve(init.handlers.request(message.method, message.params, entry.controller.signal, message.id))
            .then(result => settle(message.id, { result }), failed);
        } catch (error) { failed(error); }
        return;
      }
    }
  }

  function duplicate(id: AcpId): void {
    // One ID now describes two requests: no later result can be correlated safely.
    // Send one error, retire the original, abort the connection, and never emit its
    // eventual result under either this ID or a subsequently reused one.
    const original = inbound.get(key(id));
    ended = true;
    try { settle(id, { error: { code: ACP_ERROR.invalidRequest, message: "a request with this id is already in flight" } }); }
    finally {
      // settle removes the correlation entry, so abort its captured controller too.
      original?.controller.abort();
      unusable("duplicate in-flight ACP request id; correlation is ambiguous");
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Turn a thrown value into an error object.
 *
 * An `AcpFailure` carries a code it chose; anything else is an internal fault
 * and is reported as one WITHOUT its message, which may name paths inside this
 * process. The detail goes to the log, not to the peer.
 */
function toAcpError(error: unknown, method: string): AcpErrorObject {
  if (recordsBusy(error)) {
    const code = ["initialize", "session/new", "session/load", "session/fork", "_amc/session/fork"].includes(method) ? BUSY_AT_START : RECORDS_BUSY;
    return { code: ACP_ERROR.internal, message: busyWords(code), data: { code } };
  }
  if (error instanceof AcpFailure) {
    return error.acpData === undefined
      ? { code: error.acpCode, message: error.message }
      : { code: error.acpCode, message: error.message, data: error.acpData };
  }
  // A residency refusal carries only its decision's fixed codes, never its message (which names destinations and rules).
  if (error instanceof EgressBlocked) {
    return { code: ACP_ERROR.internal, message: "AMC's residency check refused a request before it was sent",
      data: { code: "AMC_RESIDENCY_EGRESS_BLOCKED", reason: error.decision.reason, detail: error.decision.detail ?? error.decision.reason } };
  }
  // An integrity refusal (a session start or budget admission) carries its fixed code; the findings stay in the log.
  if (startRefusalFinding(error) === NEVER_CLOSED_FINDING) {
    return { code: ACP_ERROR.internal, message: `${NEVER_CLOSED_FINDING} ${NEVER_CLOSED_NEXT_STEP}`, data: { code: "AMC_EVIDENCE_INTEGRITY", reason: "RECORD_NEVER_CLOSED" } };
  }
  if (isLlmError(error) && error.code === "AMC_EVIDENCE_INTEGRITY") {
    return { code: ACP_ERROR.internal, message: "Workspace evidence failed verification, so AMC refused; run amc verify in the workspace to see every finding",
      data: { code: "AMC_EVIDENCE_INTEGRITY" } };
  }
  // An AMC home trust list that cannot be used: its fixed code and the renewal step, never its message (which can name a path).
  if (error instanceof TrustListError) {
    return { code: ACP_ERROR.internal, message: `The AMC home trust list on this machine cannot be used (${error.code}), so AMC refused. ${TRUST_LIST_NEXT_STEP}`,
      data: { code: error.code } };
  }
  return { code: ACP_ERROR.internal, message: "the method failed" };
}
