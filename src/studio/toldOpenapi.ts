/** /api/v1/told in Studio's API description. src/api/toldRouter.ts answers it and docs/WHAT_AN_AI_WAS_TOLD.md explains it. */
import { flag, full, integer, list, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const part = full({
  kind: { ...text, enum: ["rules", "instruction", "style", "file", "about-you", "skill", "tools", "time", "added", "question", "summary", "other"] },
  title: text, from: { ...text, description: "Who wrote it." }, text: { type: ["string", "null"], description: "The words as they went out, or null." },
  missing: { type: ["string", "null"], enum: ["deleted", "owner-only", null], description: "Why the words are null: they were deleted from the record, or only an owner who signed in at this computer reads them here." },
  length: { type: ["integer", "null"], description: "How many characters the words have. Null when they were deleted." },
  hidden: { ...flag, description: "Something in it looks like a key, and a mark stands in its place." }, since: { ...integer, description: "The question with which the words went out. A later one only names them as unchanged." },
  step: { ...integer, description: "The request of this answer with which it came. 1 is the first." }, row: full({ number: integer, id: text, sha256: text }), notes: stringList
});

export function toldOperations(): Paths {
  return protectedEndpoints("What an AI was told", [{ method: "GET", path: "/told", summary: "Read what the AI was told for one answer in a chat of yours",
    description: "AMC reads the signed record of the chat and builds the first request of the answer again to compare it. It writes nothing. The words of instruction files, of the set-up of an agent, of skills and of texts that somebody else wrote come only for an owner who signed in at this computer. Everybody else gets the name, the writer, the length and the signed row of these parts. It shows what went to the AI, not whether the AI followed it.",
    query: { chat: { ...text, pattern: "^[a-f0-9]{64}$" }, question: { ...integer, minimum: 1, description: "The number of the question in the chat, counted from 1." } }, requiredQuery: ["chat", "question"],
    data: full({
      message: integer, sessionId: text, agentId: text, ai: full({ provider: text, model: text }), at: integer, requests: { ...integer, description: "How often AMC asked the AI for this answer." },
      check: { ...text, enum: ["same", "different", "deleted", "unknown"], description: "Whether the first request, built again from the record, is the one that was signed." },
      parts: list(part), before: full({ questions: integer, files: integer, toolResults: integer, olderParts: flag }), results: integer, says: { ...stringList, description: "The same in sentences." },
      aboutYou: { ...flag, description: "What AMC keeps about the person stands in it." }, file: full({ name: text, text: { ...text, description: "Everything as Markdown. The file is not signed." } })
    }),
    responses: { "404": { description: "No such chat of this person, no such question, or a copied answer whose older chat is gone." }, "409": { description: "The record of the chat does not verify." } } }]);
}
