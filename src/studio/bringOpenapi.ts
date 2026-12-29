/** /api/v1/bring in Studio's API description. src/api/bringRouter.ts answers it and docs/NATIVE_SKILLS.md explains it. */
import { CODEX_ASKS } from "../importers/bringCodexTools.js";
import { PASTED_LIMIT, PASTED_MESSAGE, PROGRAM_IDS } from "../importers/bringTypes.js";
import { flag, full, integer, list, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const orNull = (type: string, description: string) => ({ type: [type, "null"], description });

const program = { ...text, enum: [...PROGRAM_IDS] };
const kind = { ...text, enum: ["instructions", "skill", "command", "tool", "note"] };
const id = { ...text, description: "What names this thing in the next requests. AMC looks it up again each time." };
const items = { ...list({ ...text, minLength: 1, maxLength: 4_096 }), minItems: 1, maxItems: 1_000, uniqueItems: true, description: "Choose up to 1,000 ids at a time from the full list." };
const fingerprint = { ...text, pattern: "^[a-f0-9]{64}$", description: "The digest of the preview that the person saw. Fewer things than it showed may be sent." };
const undo = { ...text, description: "The number of the copy, from the answer to it." };
const stays = { ...list(full({ what: text, why: text })), description: "What does not come along, and why." };
const never = { ...stays, description: "What never comes along from this program, and why. The same list as in the answer of GET /bring." };
const left = { ...list(full({ name: text, why: text })), description: "The things that stayed as they were, and why." };
const line = full({ kind: { ...text, enum: ["name", "answers", "language", "work", "tools"], description: "A guess at what the line is about." }, text: orNull("string", "Null when it holds what looks like a key or a password."),
  tooLong: { ...flag, description: "Longer than the 160 characters of a line that About you takes. The person shortens it first." },
  holds: { ...stringList, description: "What it holds that points to a person or opens something. About you refuses such a line." }, unsure: { ...flag, description: "The other assistant was not sure." } });
const lines = { ...list(line), description: "Single lines. Send the chosen ones to POST /api/v1/about-you/lines with from: brought." };
const shown = full({
  id, kind, name: text, comes: { ...flag, description: "Whether a copy takes it." }, why: orNull("string", "Why it does not come along."),
  text: orNull("string", "Of a skill or command its text, of a tool program its start command or address: exactly what is saved. Of an instruction the text for PUT /api/v1/about-you/always, null when it is too long or holds a key."), lines,
  files: { ...list(full({ path: text, bytes: integer })), description: "Every file that is saved." }, changed: { ...stringList, description: "What is different in the copy." }, leftOut: stays,
  warnings: { ...stringList, description: "What a person should know before they copy it." },
  needsKey: { ...list(full({ name: text, saveAs: { ...text, description: "The name under which the person saves the key again." } })), description: "Names only. No value is read out, kept or shown." }
});

const refused = {
  "400": { description: "AMC did not understand the request." },
  "403": { description: "Not an owner with an account, or AMC was started by an AI agent." }
};
const readOnly = { ...refused, "403": { description: "Not an owner with an account, AMC was started by an AI agent, or the signed records of this workspace do not verify." } };
const changed = "Something changed after it was shown, was never shown, or is gone. Nothing was copied.";

export function bringOperations(): Paths {
  return protectedEndpoints("Bringing things over", [
    { method: "GET", path: "/bring", sessionOnly: true, summary: "Read what Claude Code and Codex left on this computer: names and sizes",
      description: "Only a workspace owner on this computer can read the list. AMC reads folder entries, the tool list in Claude Code settings and, once the open folder is trusted, its file .mcp.json, its hooks and its rules. It leaves sign-in settings out of the answer and copies nothing.",
      data: full({ found: list(full({ id: program, name: text, items: list(full({ id, kind, name: text, size: orNull("integer", "In bytes. Null when AMC did not measure it.") })), stays,
        asks: orNull("string", "Its tool programs come only after it was asked for them with POST /bring/codex. What a person reads before that. Null when there is nothing to ask."), asked: { ...flag, description: "It was asked since AMC started." } })),
        here: { ...full({ trusted: flag, hooks: integer, helpers: integer, rules: integer, skills: integer, commands: integer, settings: { ...flag, description: "Settings of Claude Code are there and stay closed until the folder is trusted." } }),
          description: "How many things of Claude Code the open folder has besides its tool programs. Hooks and rules count once the folder is trusted." } }) },
    { method: "POST", path: "/bring/codex", sessionOnly: true, nativeIntent: true, summary: "Start your own Codex once and ask for its tool programs",
      description: `${CODEX_ASKS} The names of settings and keys are kept in memory until AMC stops, never a value. Read the list again with GET /bring.`, body: only({}), data: full({ tools: integer }),
      responses: { ...readOnly, "409": { description: "Codex is not there, or did not give a list that AMC can read." } } },
    { method: "POST", path: "/bring/preview", sessionOnly: true, nativeIntent: true, summary: "Read what a copy would bring, before anything is copied", body: only({ from: program, items }),
      data: full({ from: program, digest: { ...fingerprint, description: "Of every thing in this answer and every byte that a copy would write." }, items: list(shown), stays: never }), responses: { ...refused, "409": { description: "One of the things is not there any more." } } },
    { method: "POST", path: "/bring/apply", sessionOnly: true, nativeIntent: true, summary: "Copy exactly what a preview showed",
      description: "Nothing that it adds works yet: a skill or command waits until a person accepts it, and a tool program until it is reviewed. No program is started. The lines of instructions and notes are not copied here; they go to About you one by one.",
      body: only({ from: program, items, digest: fingerprint }), responses: { ...readOnly, "409": { description: changed } },
      data: full({ brought: integer, of: integer, left, lines: { ...stringList, description: "The things in the request that only have lines, which this does not copy." }, undo: orNull("string", "What takes this copy back. Null when nothing was copied."), stays: never }) },
    { method: "POST", path: "/bring/undo", sessionOnly: true, nativeIntent: true, summary: "Take one copy back",
      description: "It takes out what this copy added, unless somebody changed, signed or accepted it since. Nothing is deleted: AMC keeps the files in a folder that no chat reads.",
      body: only({ undo }), data: full({ takenBack: integer, of: integer, left, kept: orNull("string", "The folder in which AMC keeps what it took out.") }),
      responses: { ...readOnly, "404": { description: "AMC does not know this copy, or took it back already." }, "409": { description: "AMC cannot read what this copy added." } } },
    { method: "POST", path: "/bring/pasted", sessionOnly: true, nativeIntent: true, summary: "Cut the pasted answer of another assistant into single lines",
      description: "No AI is asked, and nothing is kept.", body: only({ text: { ...text, maxLength: PASTED_LIMIT } }), data: full({ lines, leftOut: stays }),
      responses: { ...refused, "400": { description: `${refused["400"].description} PASTED_TOO_LONG. ${PASTED_MESSAGE}` },
        "413": { description: `The request exceeds 1 MiB. PASTED_TOO_LONG. ${PASTED_MESSAGE}` } } }
  ]);
}
