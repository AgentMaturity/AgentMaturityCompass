import { AdapterRegistry } from "../llm/adapter/adapterRegistry.js";
import { LlmDispatchError, type LlmCallSpec } from "../llm/adapter/llmRuntime.js";
import { StreamRecorder, type SettledStream } from "../llm/adapter/streamRecorder.js";
import { prepareRequest } from "../llm/request/prepareRequest.js";
import type { StreamChunk } from "../llm/streamChunk.js";
import type { RequestHeaderMeta } from "../session/requestHeaderMeta.js";
import type { RequestResponseMeta } from "../session/requestOutcomeMeta.js";
import type { SessionService } from "../session/sessionService.js";
import type { LoopLlm } from "./stepRunner.js";

export interface RecordedReplayResponse {
  readonly header: RequestHeaderMeta;
  readonly response: RequestResponseMeta;
  readonly chunks: readonly StreamChunk[];
}

function recordedRoute(spec: LlmCallSpec, header: RequestHeaderMeta) {
  const registry = new AdapterRegistry();
  const offline = (): never => { throw new Error("Recorded replay has no model transport."); };
  registry.register({
    providerId: spec.providerId,
    baseUrl: "https://replay.invalid",
    credentialRef: null,
    models: [spec.model],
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

/** Encode from the replay session and compare before giving the loop any recorded response. */
export function recordedReplayModel(
  session: SessionService,
  next: (spec: LlmCallSpec) => RecordedReplayResponse,
  compare: (response: RecordedReplayResponse, actualDigest: string) => void
): LoopLlm {
  return {
    prepare(spec) {
      const recorded = next(spec);
      const httpStatus = recorded.response.httpStatus;
      if (httpStatus === null || httpStatus < 200 || httpStatus >= 300) throw new Error("Recorded model response lacks a successful status.");
      const route = recordedRoute(spec, recorded.header);
      const { headerEventId, requestDigest } = prepareRequest(session, {
        ...spec, encoderId: route.encoderId, encoderVersion: route.encoderVersion
      });
      compare(recorded, requestDigest);
      let streamed = false;
      let settled: SettledStream | null = null;
      async function* stream(status: number): AsyncIterable<StreamChunk> {
        const recorder = new StreamRecorder({ session, pinned: route, headerEventId, requestDigest, now: Date.now,
          credential: { ref: "(none)", configured: false, source: null }, secret: null, dispatchAttempted: () => false });
        for (const chunk of recorded.chunks) {
          recorder.push(chunk);
          yield chunk;
        }
        settled = recorder.complete(status);
      }
      return {
        route, headerEventId, requestDigest,
        get settled() { return settled; },
        stream() {
          if (streamed) throw new LlmDispatchError("This recorded model response has already been consumed.");
          streamed = true;
          return stream(httpStatus);
        }
      };
    }
  };
}
