/** /api/v1/computer in Studio's API description. src/api/computerRouter.ts answers it and docs/DOCTOR.md explains it. */
import { flag, full, integer, list, object, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const one = { id: { ...text, description: "Names the repair. Send it back to have it done." }, check: { ...text, description: "The row of the check that it puts right." }, says: text };
const refused = { "403": { description: "Not an owner with an account on this computer." } };

export function computerOperations(): Paths {
  return protectedEndpoints("This computer", [
    { method: "GET", path: "/computer/repairs", sessionOnly: true, summary: "List what AMC can put right by itself. Changes nothing", data: full({ repairs: list(full(one)) }), responses: refused },
    { method: "POST", path: "/computer/repairs", sessionOnly: true, nativeIntent: true, summary: "Do the repairs that the owner read",
      description: "A repair closes a file to other people or adds a missing file of AMC. None removes a file or signs a rule. AMC writes a signed record first.",
      body: only({ ids: { ...stringList, minItems: 1, maxItems: 20 } }), data: full({ repairs: list(full({ ...one, done: flag })) }),
      responses: { ...refused, "409": { description: "Something changed meanwhile, or AMC is locked and cannot write the record." } } },
    { method: "GET", path: "/computer/report", sessionOnly: true, summary: "Make a text for somebody who helps. AMC sends it nowhere",
      description: "Versions, what the check found and the end of the log. Keys, passwords, sign-in links, mail addresses and the name of the home folder are taken out.", data: full({ text }), responses: refused },
    { method: "GET", path: "/computer/leaving", sessionOnly: true, summary: "Say how to take AMC off this computer. Removes nothing",
      data: full({ steps: list(full({ title: text, text, run: { type: ["string", "null"] } })), folders: list(full({ what: text, path: text, bytes: integer, atLeast: { ...flag, description: "True when AMC measured only a part." } })) }), responses: refused },
    { method: "POST", path: "/computer/newer", sessionOnly: true, nativeIntent: true, summary: "Ask for the number of the newest release",
      description: "Asks one fixed address at github.com and sends nothing about this computer. AMC installs nothing. With `weekly` it asks only for a person who chose `news.version` weekly, and at most once in seven days on this computer.",
      body: { ...object({ weekly: { ...flag, const: true, description: "A page asks by itself. The answer is then what AMC knows, or null, and never an error for a look without an answer." } }), additionalProperties: false },
      data: { oneOf: [full({ here: text, newest: text, newer: { ...flag, description: "False also when this AMC is ahead of the last release." }, get: full({ says: text, run: { type: ["string", "null"] } }) }), { type: "null" }] },
      responses: { ...refused, "409": { description: "No answer, or one that AMC cannot read." } } }
  ]);
}
