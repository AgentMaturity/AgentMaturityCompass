import type { RequestEncoder } from "./requestEncoder.js";
import { RequestEncodingError } from "./requestSpec.js";

export interface HelperLine {
  role: "user" | "assistant";
  text: string;
}
export function helperTranscript(lines: readonly HelperLine[]): Buffer {
  return Buffer.from(JSON.stringify(lines.map(({ role, text }) => ({ role, text }))), "utf8");
}

// v1 describes stdin only. No system instructions, even the local record label.
export const helperTextEncoder: RequestEncoder = {
  id: "helper-text",
  version: 1,
  encode(request) {
    if (request.tools !== null || request.messages.at(-1)?.role !== "user")
      throw new RequestEncodingError("A helper needs a question without tools.");
    const lines: HelperLine[] = [];
    for (const { role, parts } of request.messages) {
      if (role !== "user" && role !== "assistant") throw new RequestEncodingError("Unexpected helper message.");
      for (const part of parts) {
        if (part.kind !== "text") throw new RequestEncodingError("A helper takes only text.");
        const last = lines.at(-1);
        if (role === "assistant" && last?.role === "assistant") last.text += part.text;
        else lines.push({ role, text: part.text });
      }
    }
    const bytes = helperTranscript(lines);
    if (bytes.length > 131072) throw new RequestEncodingError("This chat is too long. Start a new one.");
    return bytes;
  },
};
