/** /api/v1/keeping in Studio's API description. src/api/keepingRouter.ts answers it, docs/BACKUPS.md explains it. */
import { flag, full, integer, list, object, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const card = { file: text, madeTs: integer, bytes: integer, planned: { ...flag, description: "Made by the plan. AMC deletes only such copies." } };
const summary = { ...text, description: "Whether the copy is whole. If not, it counts the files that are missing, damaged or left out. It also says whether the records check out." };
const plan = object({ every: text, keep: integer, nextTs: integer, failed: { anyOf: [full({ ts: integer, why: text }), { type: "null" }] },
  last: full({ ts: integer, summary }) }, ["every", "keep", "nextTs", "failed"]);
const copies = { folder: { ...text, description: "Always the folder AMC copies in the home folder of the person who started AMC." }, copies: list(full(card)),
  plan: { anyOf: [plan, { const: "locked" }, { type: "null" }],
    description: "The copies that AMC makes by itself, or locked when AMC cannot read its key store now. The password stands in no answer." } };
const floor = { anyOf: [full({ days: integer, why: stringList }), { type: "null" }], description: "The smallest number of days and who asks for it. Null when nobody does." };
const holds = full({ holds: list(full({ id: text, reason: text, by: text, sinceTs: integer, untilTs: { type: ["integer", "null"] },
  what: { anyOf: [full({ kind: { const: "everything" } }), full({ kind: { const: "chat" }, name: text }), full({ kind: { const: "part" } })] } })),
  unknown: { ...integer, description: "Older holds whose signature AMC cannot check. They block every deletion." }, chats: list(full({ number: text, name: text })) });
const maybe = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
const locks = full({ words: flag, notes: flag, key: maybe(full({ madeTs: integer, trusted: flag })), keyDays: integer, powerCut: flag, place: { enum: ["here", "database"] }, outsideTs: maybe({ type: "number" }) });
const notOwner = "Not an owner with an account on this computer, or AMC only reads here.", misfit = "INPUT_INVALID: a field is missing, unknown or outside its limits. Nothing was changed.";
const read = { "403": { description: notOwner }, "409": { description: "AMC is locked, busy, or something must not be deleted now. The text says which." } };
const refused = { ...read, "400": { description: misfit } }, newPassword = { "400": { description: `COPY_PASSWORD_SHORT: the password is too short. ${misfit}` } };

export function keepingOperations(): Paths {
  return protectedEndpoints("Records and copies", [
    { method: "GET", path: "/keeping/copies", sessionOnly: true, summary: "List the copies of this workspace that AMC made here", data: full(copies), responses: read },
    { method: "POST", path: "/keeping/copies", sessionOnly: true, nativeIntent: true, summary: "Make a locked copy of the workspace and read it back",
      body: only({ password: { ...text, description: "Locks the copy. It stands in no answer and no record." } }), data: full({ made: object({ ...card, files: integer, summary, beforeUpdate: flag }, [...Object.keys(card), "files"]), ...copies }),
      responses: { ...refused, ...newPassword,
        "409": { description: "For COPY_BUSY check whether the copy exists before retrying. For COPY_TOO_LARGE check the files with amc backup preview. For COPY_TIMEOUT try again when the disk is less busy. A lock or a hold can also prevent a copy." } } },
    { method: "POST", path: "/keeping/copies/try", sessionOnly: true, nativeIntent: true, summary: "Open a copy with its password and compare its files",
      description: "The copy stays as it is. COPY_TIMEOUT means the check ran out of time. COPY_FAILED means that AMC could not read the file just now.", body: only({ file: text, password: text }),
      data: full({ file: text, files: integer, madeTs: integer, summary, current: { ...flag, description: "False when the copy is older than the rules and holds that count now. AMC then takes it out for reading only." } }),
      responses: { ...refused, "403": { description: `COPY_PASSWORD_WRONG: this is not the password of this copy, so ask for it again. ${notOwner}` }, "404": { description: "No copy with this name in the folder." } } },
    { method: "POST", path: "/keeping/copies/plan", sessionOnly: true, nativeIntent: true, summary: "Make a copy by itself every day or every week while AMC runs", body: only({ every: { enum: ["day", "week"] }, keep: { type: "integer", minimum: 2, maximum: 60 }, password: text }),
      data: full(copies), responses: { ...refused, ...newPassword } },
    { method: "POST", path: "/keeping/copies/plan/end", sessionOnly: true, nativeIntent: true, summary: "End these copies. The ones that are there stay", body: only({}), data: full(copies), responses: refused },
    { method: "GET", path: "/keeping/times", sessionOnly: true, summary: "How long a law or the organisation wants records to stay here", data: full({ words: floor, checks: floor }), responses: read },
    { method: "GET", path: "/keeping/locks", sessionOnly: true, summary: "Whether stored words are locked, how old the key is, what a power cut can take, and where the records are", data: locks, responses: read },
    { method: "POST", path: "/keeping/locks/key", sessionOnly: true, nativeIntent: true, summary: "Make a new key for new words. Older words keep theirs", body: only({}), data: locks, responses: refused },
    { method: "GET", path: "/keeping/requests", sessionOnly: true, summary: "Signed requests of people for their data, without a name or a fingerprint", responses: read,
      data: full({ requests: list(full({ id: text, openedTs: integer, kind: maybe(text), done: flag, next: maybe({ ...text, description: "The command that goes on with it." }) })), simple: { ...integer, description: "Requests without a signed record that still wait." } }) },
    { method: "GET", path: "/keeping/holds", sessionOnly: true, summary: "What must not be deleted here, why and since when", data: holds, responses: read },
    { method: "POST", path: "/keeping/holds", sessionOnly: true, nativeIntent: true, summary: "Keep everything here, or one of the owner's own chats, from being deleted",
      body: { ...object({ reason: text, chat: { ...text, description: "The number of one chat. Without it the hold counts for everything here." } }, ["reason"]), additionalProperties: false }, data: holds, responses: refused },
    { method: "POST", path: "/keeping/holds/end", sessionOnly: true, nativeIntent: true, summary: "End a hold. Whoever placed it cannot, as long as there is another owner", body: only({ id: text, password: text }), data: holds, responses: refused }
  ]);
}
