/** /api/v1/program-passes in Studio's API description. src/api/programPassRouter.ts answers it and docs/PROGRAM_PASS.md explains it. */
import { flag, full, integer, list, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const name = { ...text, description: "Up to 40 small letters, digits and hyphens." };
const lastTs = { ...integer, description: "When the pass ends, in milliseconds." };
const from = { ...stringList, maxItems: 10, description: "The web pages that may use it, each by its full address. Empty for a program that is not a web page." };
const passes = list(full({ name, from, madeBy: text, madeTs: integer, lastTs, ended: flag, usedTs: { type: ["integer", "null"], description: "When it was last used. A note without a signature." } }));
const refused = { "403": { description: "Not an owner with an account on this computer, a wrong password, or AMC was started by an AI agent." }, "409": { description: "The list of passes does not check out, changed meanwhile, has this name already, or AMC is locked." } };

export function programPassOperations(): Paths {
  return protectedEndpoints("Passes for programs", [
    { method: "GET", path: "/program-passes", sessionOnly: true, summary: "List the passes of programs that can only read", data: full({ passes }), responses: refused },
    { method: "POST", path: "/program-passes", sessionOnly: true, nativeIntent: true, summary: "Make a pass for a program. The answer holds it once",
      description: "AMC keeps only the fingerprint of the pass. The program sends it in the header x-amc-program-pass and can then read scores, records and states.",
      body: only({ name, days: { ...integer, minimum: 1, maximum: 90 }, from, password: { ...text, description: "The password of the owner who is signed in. It stands in no answer and no record." } }), data: full({ pass: text, lastTs }), responses: { ...refused, "400": { description: "The name, the days or an address of a web page is not possible." } } },
    { method: "POST", path: "/program-passes/end", sessionOnly: true, nativeIntent: true, summary: "End a pass at once", body: only({ name }), data: full({ passes }),
      responses: { ...refused, "404": { description: "AMC has no pass with this name that still works." } } }
  ]);
}
