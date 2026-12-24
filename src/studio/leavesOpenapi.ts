/** /api/v1/leaves in Studio's API description. src/api/leavesRouter.ts answers it, and docs/WHAT_LEAVES.md explains it. */
import { flag, full, integer, list, object, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const way = object({ id: text, title: text, state: { ...text, enum: ["closed", "open", "unknown"] }, text,
  places: { ...stringList, description: "The names of the places, for an owner. Empty for others." }, page: { ...text, description: "The page of the console where it changes." } },
["id", "title", "state", "text", "places"]);

export function leavesOperations(): Paths {
  return protectedEndpoints("What leaves this computer", [
    { method: "GET", path: "/leaves", summary: "Read which ways out are open now", data: full({ ways: list(way) }),
      description: "Each way that AMC can send something, as it is set up at this moment. Never a key, a header or a whole address." },
    { method: "GET", path: "/leaves/went", summary: "Read what went out in the last 30 days", description: "For owners and auditors. Counted from records whose signature AMC checked. It names places and never what was sent.",
      data: full({ since: integer, until: integer, known: { ...flag, description: "False when AMC could not check its records." }, more: integer,
        places: list(full({ kind: { ...text, enum: ["ai", "site", "message"] }, place: text, times: integer, refused: integer, last: integer })) }),
      responses: { "403": { description: "Only an owner or an auditor can see what went out." } } }
  ]);
}
