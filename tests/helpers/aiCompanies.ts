import { createServer } from "node:http";

/** The AIs whose own way of writing a request and an answer the server below speaks. */
export const AI_COMPANIES = ["anthropic", "openai", "openai-responses", "deepseek", "gemini", "ollama"] as const;
export type AiCompany = typeof AI_COMPANIES[number];
export interface Heard { readonly role: string; readonly text: string }
/** No company answers this message. */
export const NO_ANSWER = "Fail, please.";

const event = (value: Record<string, unknown>): string => `${typeof value.type === "string" ? `event: ${value.type}\n` : ""}data: ${JSON.stringify(value)}\n\n`;
const usage = { input_tokens: 10, output_tokens: 3 };
/** One answer in the words of each company, with its own marks around it, and with a thought first where AMC lets the model think. */
const ANSWERS: Record<AiCompany, (text: string, thought: string) => string> = {
  anthropic: (text, thought) => [{ type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: thought } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "bWFyaw==" } }, { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text } }, { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }, { type: "message_stop" }].map(event).join(""),
  openai: text => [{ choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } }].map(event).join("") + "data: [DONE]\n\n",
  "openai-responses": text => {
    const part = { type: "output_text", text, annotations: [] }, item = { type: "message", id: "item_mark", status: "completed", role: "assistant", content: [part] }, at = { output_index: 0, item_id: "item_mark", content_index: 0 };
    return [{ type: "response.created", response: { id: "resp_mark" } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
      { type: "response.content_part.added", ...at, part: { ...part, text: "" } }, { type: "response.output_text.delta", ...at, delta: text },
      { type: "response.output_text.done", ...at, text }, { type: "response.content_part.done", ...at, part }, { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { id: "resp_mark", status: "completed", output: [item], usage: { ...usage, total_tokens: 13, input_tokens_details: { cached_tokens: 0 } } } }]
      .map((frame, sequence_number) => event({ ...frame, sequence_number })).join("");
  },
  deepseek: text => [{ choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 10 } }]
    .map(frame => event({ id: "chat_mark", object: "chat.completion.chunk", created: 1, model: "fixture-model", ...frame })).join("") + "data: [DONE]\n\n",
  gemini: (text, thought) => event({ responseId: "response_mark", modelVersion: "fixture-model", candidates: [{ index: 0, content: { role: "model",
    parts: [{ text: thought, thought: true, thoughtSignature: "bWFyaw==" }, { text, thoughtSignature: "bWFyaw==" }] }, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, thoughtsTokenCount: 2, totalTokenCount: 15 } }),
  ollama: (text, thought) => [{ message: { role: "assistant", thinking: thought }, done: false }, { message: { role: "assistant", content: text }, done: false },
    { message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 10, eval_count: 3 }]
    .map(frame => `${JSON.stringify({ model: "fixture-model", created_at: "2026-09-11T05:30:00Z", ...frame })}\n`).join("")
};
const companyOf = (url: string): AiCompany => url.startsWith("/v1/messages") ? "anthropic" : url.startsWith("/v1/chat/completions") ? "openai" : url.startsWith("/v1/responses") ? "openai-responses"
  : url.startsWith("/chat/completions") ? "deepseek" : url.startsWith("/api/chat") ? "ollama" : "gemini";

/**
 * What a model reads in a request, whichever company it was written for: the conversation without the context that AMC adds.
 * Two messages in a row from one side are one text here, because some companies take them only like that.
 */
export function heardBy(body: string): readonly Heard[] {
  const request = JSON.parse(body) as { messages?: unknown[]; input?: unknown[]; contents?: unknown[] };
  return ((request.messages ?? request.input ?? request.contents ?? []) as { role: string; content?: string | { text: string }[]; parts?: { text: string }[] }[])
    .filter(message => message.role !== "system" && message.role !== "developer")
    .flatMap(({ role, content, parts }) => (typeof content === "string" ? [content] : (content ?? parts ?? []).map(part => part.text))
      .map(text => ({ role: role === "model" ? "assistant" : role, text: text.replace(/\n*Current runtime context\. [\s\S]*$/, "") })))
    .filter(part => part.text !== "")
    .reduce<Heard[]>((said, part) => said.at(-1)?.role === part.role ? [...said.slice(0, -1), { role: part.role, text: `${said.at(-1)!.text}\n\n${part.text}` }] : [...said, part], []);
}

/** Six AI companies on one local port. Each answers in its own format, names itself, and thinks first. */
export async function startAiCompanies(): Promise<{ readonly baseUrl: string; readonly requests: { readonly company: AiCompany; readonly body: string }[]; close(): Promise<void> }> {
  const requests: { company: AiCompany; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8").on("data", (piece: string) => { body += piece; }).on("end", () => {
      const company = companyOf(req.url ?? "");
      requests.push({ company, body });
      if (heardBy(body).at(-1)?.text === NO_ANSWER) { res.writeHead(400, { "content-type": "application/json" }); res.end("{}"); return; }
      res.writeHead(200, { "content-type": company === "ollama" ? "application/x-ndjson" : "text/event-stream" });
      res.end(ANSWERS[company](`Answer ${requests.length} from ${company}`, `A thought of ${company}`));
    });
  });
  await new Promise<void>(done => { server.listen(0, "127.0.0.1", done); });
  const { port } = server.address() as { port: number };
  return { baseUrl: `http://127.0.0.1:${port}`, requests,
    close: () => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }) };
}
