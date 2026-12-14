import type { IncomingMessage, ServerResponse } from "node:http";

// Keyless protocol fixtures for a fresh workspace. They respond only to the
// expected SDK request and never connect to a provider or echo a credential.
export function vendorReply(req: IncomingMessage, res: ServerResponse, body: string, hits: string[]): boolean {
  const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  if (req.method !== "POST" || !(path === "/v1/messages" || path.endsWith(":generateContent"))) return false;
  const packet = JSON.parse(body);
  if (req.headers["x-api-key"] || req.headers.authorization || req.headers["x-goog-api-key"] || req.headers["x-amc-lease"]
      || packet.tools?.length) {
    res.writeHead(400).end();
    return true;
  }
  if (path.startsWith("/v1beta/models/") && path.endsWith(":generateContent")) {
    hits.push("gemini");
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "Box B" }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 } }));
    return true;
  }
  hits.push("claude");
  const message = {
    id: "msg_01AMCFixture", model: packet.model, role: "assistant", type: "message", content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 }
  };
  if (!packet.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...message, content: [{ type: "text", text: "Box B" }], stop_reason: "end_turn",
      usage: { ...message.usage, output_tokens: 2 } }));
    return true;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  for (const item of [
    { type: "message_start", message },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Box B" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: "message_stop" }
  ]) res.write(`event: ${item.type}\ndata: ${JSON.stringify(item)}\n\n`);
  res.end();
  return true;
}
