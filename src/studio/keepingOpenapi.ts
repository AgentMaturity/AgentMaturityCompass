/** /api/v1/keeping in Studio's API description. src/api/keepingRouter.ts answers it, docs/BACKUPS.md explains it. */
import { full, integer, list, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const card = { file: text, madeTs: integer, bytes: integer };
const copies = { folder: { ...text, description: "Always the folder AMC copies in the home folder of the person who started AMC." }, copies: list(full(card)) };
const floor = { anyOf: [full({ days: integer, why: stringList }), { type: "null" }], description: "The smallest number of days and who asks for it. Null when nobody does." };
const refused = { "403": { description: "Not an owner with an account on this computer, or AMC only reads here." }, "409": { description: "AMC is locked, busy, or something must not be deleted now. The text says which." } };

export function keepingOperations(): Paths {
  return protectedEndpoints("Records and copies", [
    { method: "GET", path: "/keeping/copies", sessionOnly: true, summary: "List the copies of this workspace that AMC made here", data: full(copies), responses: refused },
    { method: "POST", path: "/keeping/copies", sessionOnly: true, nativeIntent: true, summary: "Make a locked copy of the workspace and read it back",
      body: only({ password: { ...text, description: "Locks the copy. It stands in no answer and no record." } }), data: full({ made: full({ ...card, files: integer }), ...copies }),
      responses: { ...refused, "400": { description: "The password is too short." } } },
    { method: "GET", path: "/keeping/times", sessionOnly: true, summary: "How long a law or the organisation wants records to stay here", data: full({ words: floor, checks: floor }), responses: refused }
  ]);
}
