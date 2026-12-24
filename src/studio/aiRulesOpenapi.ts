/** What an AI may do in this folder (api/aiRulesRouter.ts), for the API reference. */
import { flag, list, full, object, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const digest = { ...text, pattern: "^[a-f0-9]{64}$" };
const names = { ...stringList, minItems: 1, maxItems: 16 };
const action = { type: "object", nullable: true, description: "What the button does: names and on for a switch, page and label for a way to another page, or null.", additionalProperties: true };
const view = full({ problem: { ...text, nullable: true, description: "Why nothing can be changed here now." }, digest: { ...digest, nullable: true }, privateChats: flag,
  rows: list(full({ id: text, title: text, on: flag, sentence: text, action })),
  tools: list(full({ name: text, label: text, kind: text, on: flag, now: text, action, why: { ...text, nullable: true }, details: stringList })) });
const shown = { digest, words: stringList, weaker: { ...stringList, description: "Every point that makes AMC less strict. Send them back as confirmed." }, also: { ...stringList, description: "Questions and chats that end, and what to do afterwards." } };

export function aiRulesOperations(): Paths {
  return protectedEndpoints("Workspace policy", [
    { method: "GET", path: "/policy/ai-rules", summary: "Read what an AI may do in this folder",
      description: "Six rows in plain words, and one line for each tool with its limits. Every signed-in person may read it.", data: view,
      responses: { "409": { description: "AMC could not read the rules. Run amc verify all to see what is wrong." } } },
    { method: "POST", path: "/policy/ai-rules", summary: "Switch tools on or off for every AI in this folder",
      description: "Without approve the answer says what would change, and nothing is written. A signed-in owner sends the digest of that answer as approve, and every point of weaker as confirmed, to sign exactly those changes. A tool that comes back has its last limits. Requires the Studio origin and session proof.",
      sessionOnly: true, nativeIntent: true, body: { ...object({ change: only({ names, on: flag }), approve: digest, confirmed: stringList }, ["change"]), additionalProperties: false },
      data: object({ signed: flag, ...shown }, ["signed", "digest", "words", "weaker", "also"]),
      responses: { "201": { description: "Signed. The data also holds eventId and listDigest, the fingerprint of the new list." },
        "400": { description: "Check the required fields and their values." },
        "409": { description: "Nothing was signed, or the change stopped half-way. The code is RULES_CHANGED, RULES_NOT_TRUSTED, PLAN_FIXES_LIST, CONFIRM_WEAKER, NOTHING_TO_CHANGE, NOT_POSSIBLE or CHANGE_STOPPED." },
        "423": { description: "The vault is locked. Unlock it, then try again." } } }
  ]);
}
