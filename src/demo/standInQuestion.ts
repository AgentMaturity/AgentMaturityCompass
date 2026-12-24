import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { requestUrl, writeControlError, writeControlJson } from "../utils/controlHttpResponses.js";

const question = z.looseObject({ model: z.string().optional() });

/**
 * One question to a stand-in for an AI, as the demo and the self-test start it. Everything that is no question is answered
 * here, and the result is null: the list with its one model, an address or a body that cannot be read, any other address.
 */
export async function standInQuestion(req: IncomingMessage, res: ServerResponse, model: string): Promise<{ readonly model?: string | undefined } | null> {
  const url = requestUrl(req, res);
  if (!url) return null;
  if (url.pathname === "/v1/models") {
    writeControlJson(res, 200, { object: "list", data: [{ id: model }] });
    return null;
  }
  if (url.pathname !== "/v1/chat/completions" || req.method !== "POST") {
    res.statusCode = 404;
    res.end("not found");
    return null;
  }
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return question.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    writeControlError(res, 400, "This question cannot be read. Send JSON, as for OpenAI's chat completions.");
    return null;
  }
}
