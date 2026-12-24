/** /api/v1/helper-kinds in Studio's API description. src/api/helperKindsRouter.ts answers it and docs/HELPERS.md explains it. */
import { flag, full, list, object, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const orNull = (type: string, description: string) => ({ type: [type, "null"], description });
const listOrNull = (description: string) => ({ oneOf: [stringList, { type: "null" }], description });
const seen = { ...text, pattern: "^[a-f0-9]{64}$", description: "The fingerprint of the file that the person saw." };
const words = {
  name: { ...text, pattern: "^[a-z0-9][a-z0-9-]{0,63}$" }, description: { ...text, maxLength: 512, description: "When to use this helper. The AI of a chat reads it to choose." },
  body: { ...text, description: "The words to the helper, 16 KB at most." }, tools: listOrNull("The tools it may use, or null for those of the run that calls it. It never gets one that the run lacks."),
  maxSteps: orNull("integer", "1 to 256, or null for the limit of the run."), minutes: orNull("number", "Or null for the limit of the run. The shorter one counts."),
  permissionMode: { oneOf: [{ ...text, enum: ["plan", "default", "accept-edits", "untrusted"] }, { type: "null" }], description: "When it asks a person. It can ask more often than the run, never less." },
  skills: listOrNull("The skills it may load, or null for those of the run.")
};
const kind = full({ ...words, on: { ...flag, description: "Whether new chats and runs get it." }, place: { ...text, description: "The file, below the workspace." },
  sha256: { ...text, description: "The fingerprint of the file." }, problem: orNull("string", "Why AMC does not use this file. Then its words are not here.") });
const refused = {
  "400": { description: "AMC cannot use one of the values. The error says which one and why." },
  "403": { description: "Not an owner who signed in here, or records that do not verify." },
  "409": { description: "The name is taken, or the file changed while the person was reading it." }
};
const write = { method: "POST" as const, sessionOnly: true, nativeIntent: true, data: kind, responses: refused };

export function helperKindsOperations(): Paths {
  return protectedEndpoints("Helpers", [
    { method: "GET", path: "/helper-kinds", sessionOnly: true, summary: "Read the kinds of helper of this folder, and the ready ones",
      data: full({ kinds: list(kind), ready: list(full({ name: text, description: text, body: text, tools: stringList })), tools: { ...stringList, description: "The tools of a helper that only reads." }, modes: stringList,
        used: { ...flag, description: "Whether chats and runs use the files of this folder. AMC uses them only in a folder that a person trusts." } }) },
    { ...write, path: "/helper-kinds", summary: "Save a new or changed kind of helper", description: "It is written to .amc/agents of the workspace and nowhere else. A kind of helper only takes rights away.",
      body: object({ from: { ...seen, description: "For a copy: the fingerprint of the file of Claude Code that the person saw. AMC looks at the file again and writes this into the audit log." }, kind: only(words), seen: { ...seen, type: ["string", "null"], description: "The fingerprint of the file that the person saw, or null for a new one." } }, ["kind", "seen"]) },
    { method: "GET", path: "/helper-kinds/claude-code", sessionOnly: true, summary: "Look at the helpers of Claude Code before they are copied", description: "AMC reads .claude/agents of the folder and of the person who runs AMC. It saves nothing.",
      data: full({ found: list(full({ from: { ...text, description: "Where the file stands." }, sha256: text, kind: { oneOf: [full(words), { type: "null" }] }, problem: orNull("string", "Why it cannot be copied."),
        leftOut: { ...list(full({ what: text, why: text })), description: "What does not come along, each with the reason." } })) }) },
    { ...write, path: "/helper-kinds/switch", summary: "Switch a kind of helper off, or on again", description: "Switching off renames its file. Nothing is deleted.", body: only({ name: words.name, on: flag, seen }) }
  ]);
}
