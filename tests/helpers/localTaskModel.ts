import { createServer } from "node:http";

/** Scripted local inference for the real native client. No external connection or provider account. */
export function localTaskModel(id: string, reply: (prompt: string, data: string) => string) {
  return createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id, object: "model" }] }));
      return;
    }
    let data = "";
    for await (const part of req) data += part;
    const content = reply(JSON.parse(data).messages.at(-1).content, data);
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const frame of [
      { choices: [{ index: 0, delta: { role: "assistant", content } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 15, total_tokens: 115 } }
    ]) res.write("data: " + JSON.stringify({ model: id, ...frame }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
}
