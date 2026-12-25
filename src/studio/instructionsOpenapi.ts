/** /api/v1/instructions in Studio's API description. src/api/instructionsRouter.ts answers it and docs/FOLDER_INSTRUCTIONS.md explains it. */
import { flag, full, integer, list, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const orNull = (description: string) => ({ type: ["string", "null"], description });
const name = { ...text, description: "The name in the list, for example AGENTS.md. Never a path of the computer." };
const words = { ...text, description: "At most 64 KB. A key is refused by the number of its line." };

const file = full({
  name, state: { ...text, enum: ["counts", "waits", "left-out", "too-long", "no-room", "same", "unreadable"] }, why: orNull("Why it does not count, in words. Null when it counts."),
  always: { ...flag, description: "AMC's own rules stand in it, so it cannot be left out." },
  sameAs: orNull("The file that holds the same text and counts."),
  bytes: integer, sha256: orNull("Of the exact text that an AI gets."),
  takesIn: { ...list(full({ name: text, bytes: integer, sha256: text })), description: "Files that it brings along with an @name line." },
  notes: { ...stringList, description: "What a person should look at although the file counts." }
});
const above = full({
  name: { ...text, description: "Seen from this folder, for example ../AGENTS.md." }, folder: { ...text, description: "The name of the folder in which it lies." },
  state: { ...text, enum: ["counts", "off", "new", "changed", "no-room", "too-long", "unreadable"] }, why: orNull("Why it does not count, in words. Null when it counts."),
  bytes: integer, sha256: orNull("Of the text as it is now. Null when AMC cannot read it."), notes: { ...stringList, description: "What a person should look at before they switch it on." }
});
const view = {
  organisation: orNull("The words that the organisation gives every AI on this computer, before these files. Nobody can change them here."),
  trusted: { ...flag, description: "Whether a person trusted this folder on this computer. Until then no AI gets one of these files." }, why: orNull("Why the files do not count yet."),
  switchesBroken: { ...flag, description: "The signature is invalid. Local exclusions are ignored and files above the folder stay off." },
  above: { ...list(above), description: "Files above this folder, up to the top of its Git repository. Each is off until an owner switches it on, and off again when its text changes." },
  files: { ...list(file), description: "Weakest first, as an AI gets them." }, findings: { ...stringList, description: "What amc harness audit says about these files together." },
  searched: stringList, limits: full({ fileBytes: integer, allBytes: integer }), first: { ...stringList, description: "Files that do not exist yet and can be written here." }
};
const opened = full({
  name, sha256: orNull("Of the file as it stands on the disk. Null when it does not exist yet: then the words are a beginning."), before: text,
  amc: orNull("The part that AMC wrote between its two marks. It cannot be changed here."), after: text, changeable: flag
});
const refused = { "403": { description: "Not an owner with an account at this computer, AMC runs for agents, or the signed records do not verify." },
  "404": { description: "This file is not in the list." } };

export function instructionsOperations(): Paths {
  return protectedEndpoints("Instructions of the folder", [
    { method: "GET", path: "/instructions", summary: "Read which instruction files of the folder count, and why one does not", data: full(view) },
    { method: "GET", path: "/instructions/file", summary: "Read one instruction file", query: { name }, requiredQuery: ["name"], data: opened, responses: refused },
    { method: "PUT", path: "/instructions/file", sessionOnly: true, nativeIntent: true, summary: "Save one instruction file",
      description: "sha256 is the checksum that the file had when the person opened it, null for a new one. Another checksum by now changes nothing. An open chat gets the new words with its next step. One signed row names the person, the file and both checksums, never the words.",
      body: only({ name, text: words, sha256: { type: ["string", "null"], pattern: "^[a-f0-9]{64}$" } }), data: full({ ...view, file: opened }),
      responses: { ...refused, "409": { description: "The file changed, is too long, holds what looks like a key, or the part that AMC wrote would change. The error says which." } } },
    { method: "POST", path: "/instructions/lines", sessionOnly: true, nativeIntent: true, summary: "Add one line to AGENTS.local.md",
      description: "The line goes to the end of the file, and AMC makes the file when there is none. It is checked and recorded like a whole file.",
      body: only({ text }), data: full({ ...view, file: opened }), responses: { ...refused, "409": { description: "The file would be too long, or the line holds what looks like a key." } } },
    { method: "PUT", path: "/instructions/counts", sessionOnly: true, nativeIntent: true, summary: "Leave one instruction file out, or let it count again",
      description: "The choice holds for everybody in this folder, from the next step on. AMC signs the list of files that are left out. Without a good signature local exclusions are ignored and files above the folder stay off.",
      body: { ...only({ name, counts: flag, sha256: { type: "string", pattern: "^[a-f0-9]{64}$", description: "Required to enable a file above this folder. Supply the checksum of the text that the owner opened." } }), required: ["name", "counts"] }, data: full(view), responses: { ...refused, "409": { description: "AMC's own rules stand in this file, it only leads to another one, or its text changed since the person read it." } } }
  ]);
}
