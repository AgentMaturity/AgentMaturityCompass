/**
 * What a person can check for themselves, in Studio's API description: what leaves this computer, who changed a setting and which
 * keys sign. Each route has a router of its name in src/api and a page in docs.
 */
import { surfacesOperations } from "./surfacesOpenapi.js";
import { flag, full, integer, list, object, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const way = object({ id: text, title: text, state: { ...text, enum: ["closed", "open", "asked", "unknown"], description: "asked: only when a person presses or types it." }, text,
  places: { ...stringList, description: "The names of the places, for an owner. Empty for others." }, page: { ...text, description: "The page of the console where it changes." } },
["id", "title", "state", "text", "places"]);

const value = { description: "A yes or no, a number, words, a list of words, words by name, or null." };
function settingChangesOperations(): Paths {
  return protectedEndpoints("Workspace policy", [
    { method: "GET", path: "/setting-changes", summary: "Read who changed which setting of the workspace", data: full({
      changes: list(full({ id: text, title: text, from: text, to: text, was: value, is: value, weaker: flag, at: integer, record: { ...text, description: "The signed record of the change." },
        through: { ...text, enum: ["terminal", "browser"] }, who: { type: ["string", "null"], description: "The owner, for an owner or an auditor. Null for a change in a terminal." } })),
      more: integer, unread: { ...integer, description: "Notes that did not pass their check. Nothing of them is shown." } }),
      description: "Newest first, at most 200. Read from signed notes that AMC checks each time. A person's own settings are not signed and are not here." }
  ]);
}

function leavesOperations(): Paths {
  return protectedEndpoints("What leaves this computer", [
    { method: "GET", path: "/leaves", summary: "Read which ways out are open now", data: full({ ways: list(way) }),
      description: "Each way that AMC can send something, as it is set up at this moment. Never a key, a header or a whole address." },
    { method: "GET", path: "/leaves/went", summary: "Read what went out in the last 30 days", description: "For owners and auditors. Counted from records whose signature AMC checked. It names places and never what was sent.",
      data: full({ since: integer, until: integer, known: { ...flag, description: "False when AMC could not check its records." }, more: integer,
        places: list(full({ kind: { ...text, enum: ["ai", "site", "message"] }, place: text, times: integer, refused: integer, last: integer })) }),
      responses: { "403": { description: "Only an owner or an auditor can see what went out." } } }
  ]);
}

function signingKeysOperations(): Paths {
  return protectedEndpoints("Keys for signing", [
    { method: "GET", path: "/signing-keys", summary: "Read the public halves of the keys that sign here", description: "For owners and auditors. No private key and no password is near.",
      data: full({ complete: { ...flag, description: "False when a part of the key set is missing or does not fit together." }, wall: { ...text, enum: ["up", "down", "unknown"],
        description: "What the signed file of the workspace says about agents and the keys." },
        keys: list(full({ fingerprint: text, signs: stringList, purposes: stringList, place: text, since: { type: ["string", "null"] }, before: integer, publicKey: text })) }),
      responses: { "403": { description: "Only an owner or an auditor can see the keys." } } }
  ]);
}

function daysSummaryOperations(): Paths {
  return protectedEndpoints("Evidence", [
    { method: "GET", path: "/days-summary", summary: "Save one page about some days", description: "For owners and auditors. A page in HTML with decisions, refusals, changes and what went out. No words of chats.",
      query: { from: { type: "string", format: "date", description: "The first day, in the time zone of the computer with AMC." }, to: { type: "string", format: "date", description: "The last day. At most 92 days." } },
      requiredQuery: ["from", "to"], download: { "text/html": { schema: text } }, responses: { "400": { description: "The days do not fit." }, "403": { description: "Only an owner or an auditor can save this page." } } },
    { method: "GET", path: "/passports/file", summary: "Save the newest passport of an agent", description: "For owners at the computer where AMC runs. AMC checks the passport first and records that the file was saved.",
      query: { agentId: { ...text, default: "default" } }, download: { "application/octet-stream": { schema: { type: "string", format: "binary" } } }, responses: { "403": { description: "Only an owner at the computer where AMC runs can save this file." }, "404": { description: "This agent has no passport that checks out now." } } }
  ]);
}

function takeOutOperations(): Paths {
  return protectedEndpoints("Chats", [
    { method: "GET", path: "/chats/take-out", summary: "Save everything of yours as one zip", description: "The chats of the person who signed in with every word, the sentences about them and their settings. No keys and nothing of other people.",
      download: { "application/zip": { schema: { type: "string", format: "binary" } } }, responses: { "403": { description: "Only an owner or operator who signed in at this computer can save their things." } } }
  ]);
}

export const proofOperations = (): Paths => ({ ...takeOutOperations(), ...leavesOperations(), ...settingChangesOperations(), ...signingKeysOperations(), ...daysSummaryOperations(), ...surfacesOperations() });
