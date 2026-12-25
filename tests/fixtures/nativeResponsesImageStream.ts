/** AUTHORED UNEXECUTED. Scripted HTTP edge for the actual Responses decoder.
 * No credentials, model endpoint, workspace or process is opened on import.
 */
import type { HttpResponse } from "../../src/llm/adapter/transport.js";

export function responsesImageStream(options: { reasoning?: string; phase?: string; text?: string; toolName?: string; rawArguments?: string; callId?: string; inputTokens?: number } = {}): HttpResponse {
  const responseId = "resp_native_image_fixture", itemId = "item_native_image_fixture";
  const text = options.text ?? "Native image fixture response";
  const content = { type: "output_text", text, annotations: [] };
  const tool = options.toolName !== undefined;
  const completed = tool
    ? { type: "function_call", id: itemId, status: "completed", call_id: options.callId ?? "image-read",
      name: options.toolName, arguments: options.rawArguments ?? '{"path":"fixture.txt"}' }
    : { type: "message", phase: options.phase, id: itemId, status: "completed", role: "assistant", content: [content] };
  const frames: Record<string, unknown>[] = [
    { type: "response.created", response: { id: responseId } },
    { type: "response.output_item.added", output_index: 0, item: tool
      ? { ...completed, status: "in_progress", arguments: "" }
      : { type: "message", phase: options.phase, id: itemId, status: "in_progress", role: "assistant", content: [] } }
  ];
  if (tool) {
    frames.push(
      { type: "response.function_call_arguments.delta", output_index: 0, item_id: itemId, delta: completed.arguments },
      { type: "response.function_call_arguments.done", output_index: 0, item_id: itemId, arguments: completed.arguments }
    );
  } else {
    frames.push(
      { type: "response.content_part.added", output_index: 0, item_id: itemId, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
      { type: "response.output_text.delta", output_index: 0, item_id: itemId, content_index: 0, delta: text },
      { type: "response.output_text.done", output_index: 0, item_id: itemId, content_index: 0, text },
      { type: "response.content_part.done", output_index: 0, item_id: itemId, content_index: 0, part: content }
    );
  }
  frames.push(
    { type: "response.output_item.done", output_index: 0, item: completed },
    { type: "response.completed", response: { id: responseId, status: "completed", output: [completed],
      usage: { input_tokens: options.inputTokens ?? 10, output_tokens: 3, total_tokens: (options.inputTokens ?? 10) + 3, input_tokens_details: { cached_tokens: 0 } } } }
  );
  if (options.reasoning) {
    const item = { type: "reasoning", id: options.reasoning, summary: [{ type: "summary_text", text: "hidden" }], encrypted_content: "opaque" };
    for (const frame of frames) if (frame.output_index === 0) frame.output_index = 1;
    frames.splice(1, 0,
      { type: "response.output_item.added", output_index: 0, item: { type: item.type, id: item.id, summary: [] } },
      { type: "response.reasoning_summary_text.delta", output_index: 0, item_id: item.id, summary_index: 0, delta: "hidden" },
      { type: "response.output_item.done", output_index: 0, item });
    (frames.at(-1)!.response as { output: unknown[] }).output.unshift(item);
  }
  const bytes = Buffer.from(frames.map((frame, sequence_number) => {
    const value = { ...frame, sequence_number };
    return `event: ${frame.type}\ndata: ${JSON.stringify(value)}\n\n`;
  }).join(""));
  return { status: 200, headers: { "content-type": "text/event-stream" }, body: (async function* () {
    for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
  })() };
}
