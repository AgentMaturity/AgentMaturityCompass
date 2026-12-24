/** /api/v1/changes in Studio's API description. src/api/changesRouter.ts answers it and docs/AGENT_LOOP_CONTINUITY.md explains it. */
import { flag, full, integer, list, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

const orNull = (type: string, description: string) => ({ type: [type, "null"], description });
const chat = { ...text, pattern: "^[a-f0-9]{64}$", description: "The number of the chat." };
const file = full({
  path: text, kind: { ...text, enum: ["new", "changed", "removed"] },
  added: orNull("integer", "How many lines came. Null when AMC does not know it."), removed: orNull("integer", "How many lines went."),
  text: orNull("string", "The changed lines as a unified diff without its two file lines. Keys are hidden. Null when there are none to show."),
  cut: { ...flag, description: "More lines changed than text holds." }, edits: { ...flag, description: "text holds the single changes one after the other." },
  why: orNull("string", "Why there are no lines."), answers: { ...list(integer), description: "The answers of the chat that changed the file." },
  yes: { ...list(full({ name: text, at: integer })), description: "Who said yes to these changes, by the signed decisions." }
});
const facts = full({ answer: integer, at: orNull("integer", "When the answer was complete."), provider: orNull("string", "Whose AI wrote it."), model: orNull("string", "Which one."),
  checks: { type: ["string", "null"], enum: ["passed", "failed", null], description: "The result of the checks after the last change. Null when there is none." } });
const refused = {
  "400": { description: "AMC did not understand the address." },
  "403": { description: "Not the person of the chat, not at this computer, or a program." },
  "404": { description: "AMC could not find this chat, or it has no such answer." }
};

export function changesOperations(): Paths {
  return protectedEndpoints("Changes", [
    { method: "GET", path: "/changes", sessionOnly: true, summary: "Read what a chat changed in the files",
      description: "The list comes from the signed record of the chat and holds the changes of AMC's own file tools. otherSteps counts steps that may have changed something else.",
      query: { chat, answer: { ...integer, minimum: 1, description: "One answer, by its number in the chat." }, agentId: text },
      data: full({ answer: orNull("integer", "Null for the whole chat."), files: list(file), otherSteps: integer, facts: list(facts), working: { ...flag, description: "The AI still works." }, head: orNull("string", "The newest row of the record behind this list.") }),
      responses: { ...refused, "409": { description: "AMC could not check the record of the chat, or it grew meanwhile." } } },
    { method: "GET", path: "/changes/git", sessionOnly: true, summary: "Read all open changes of the Git folder",
      description: "Also those that a command or a person made. Git runs inside the fence of AMC, without hooks.",
      query: { chat, agentId: text }, data: full({ files: list(file), more: { ...flag, description: "There are more files than the list holds." } }),
      responses: { ...refused, "409": { description: "The chat has no folder, the folder is no Git folder, or this computer has no fence." } } }
  ]);
}
