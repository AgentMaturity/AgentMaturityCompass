import { AdapterRegistry } from "../llm/adapter/adapterRegistry.js";
import { LlmDispatchError, type LlmCallSpec } from "../llm/adapter/llmRuntime.js";
import { StreamRecorder, type SettledStream } from "../llm/adapter/streamRecorder.js";
import { prepareRequest } from "../llm/request/prepareRequest.js";
import type { StreamChunk } from "../llm/streamChunk.js";
import type { RequestHeaderMeta } from "../session/requestHeaderMeta.js";
import type { RequestResponseMeta } from "../session/requestOutcomeMeta.js";
import type { SessionService } from "../session/sessionService.js";
import type { RetryPolicyConfig } from "../llm/retryPolicy.js";
import type { RecordedFailedAttempt } from "./recordedReplayRetry.js";
import type { LoopLlm } from "./stepRunner.js";

export interface RecordedReplayResponse {
  readonly header: RequestHeaderMeta;
  readonly response: RequestResponseMeta;
  readonly chunks: readonly StreamChunk[];
}

function recordedRoute(spec: LlmCallSpec, header: RequestHeaderMeta, retry: RetryPolicyConfig | undefined) {
  const registry = new AdapterRegistry();
  const offline = (): never => { throw new Error("Recorded replay has no model transport."); };
  registry.register({
    providerId: spec.providerId,
    baseUrl: "https://replay.invalid",
    credentialRef: null,
    models: [spec.model],
    ...(retry === undefined ? {} : { retry }),
    adapter: {
      id: "amc-recorded-replay",
      version: 1,
      encoderId: header.encoderId,
      encoderVersion: header.encoderVersion,
      envelope: offline,
      decode: offline
    }
  });
  return registry.pin(spec);
}

/**
 * Encode from the replay session and compare before giving the loop any recorded response. A recorded failed attempt
 * settles through the stock recorder and throws its recorded error, so the loop's own retry decision runs on it.
 */
export function recordedReplayModel(
  session: SessionService,
  next: (spec: LlmCallSpec) => RecordedReplayResponse | RecordedFailedAttempt,
  compare: (response: Pick<RecordedReplayResponse, "header">, actualDigest: string) => void,
  retry: RetryPolicyConfig | undefined
): LoopLlm {
  return {
    prepare(spec) {
      const recorded = next(spec);
      const failed = "error" in recorded ? recorded : null;
      const httpStatus = "error" in recorded ? recorded.httpStatus : recorded.response.httpStatus;
      if (failed === null && (httpStatus === null || httpStatus < 200 || httpStatus >= 300)) {
        throw new Error("Recorded model response lacks a successful status.");
      }
      const route = recordedRoute(spec, recorded.header, retry);
      const { headerEventId, requestDigest } = prepareRequest(session, {
        ...spec, encoderId: route.encoderId, encoderVersion: route.encoderVersion
      });
      compare(recorded, requestDigest);
      let streamed = false;
      let settled: SettledStream | null = null;
      async function* stream(): AsyncIterable<StreamChunk> {
        const recorder = new StreamRecorder({ session, pinned: route, headerEventId, requestDigest, now: Date.now,
          credential: { ref: "(none)", configured: false, source: null }, secret: null, dispatchAttempted: () => false });
        if (failed !== null) {
          settled = recorder.fail({ failure: failed.error.failure, kind: failed.kind, httpStatus: failed.httpStatus, cause: "recorded-failure",
            ...(failed.connectFailed === undefined ? {} : { connectFailed: failed.connectFailed }) });
          throw failed.error;
        }
        const response = recorded as RecordedReplayResponse;
        for (const chunk of response.chunks) {
          recorder.push(chunk);
          yield chunk;
        }
        settled = recorder.complete(response.response.httpStatus!);
      }
      return {
        route, headerEventId, requestDigest,
        get settled() { return settled; },
        stream() {
          if (streamed) throw new LlmDispatchError("This recorded model response has already been consumed.");
          streamed = true;
          return stream();
        }
      };
    }
  };
}
