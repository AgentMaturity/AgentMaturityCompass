import type { LlmAdapter } from "./adapter/adapterTypes.js";
import { LlmError, LLM_FAILURE_CODE } from "./llmFailure.js";

/** Consume usage before refusing a reviewed text turn. A mismatch on any frame stops subsequent prompts. */
export function checkedResponse(adapter: LlmAdapter, expected: string): LlmAdapter {
  return { ...adapter, async *decode(response) {
    let reported = false, disagreed = false;
    const reportModel = (name: unknown) => { reported = true; if (name !== expected) disagreed = true; response.reportModel?.(name); };
    yield* adapter.decode({ ...response, reportModel, strictFrames: true });
    if (!reported || disagreed)
      throw new LlmError("The reply needs the exact reviewed model ID from the provider.", LLM_FAILURE_CODE.INVALID_REQUEST);
  } };
}
