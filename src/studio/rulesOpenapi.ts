/** The rules an owner signs in the browser (api/rulesRouter.ts), for the API reference. */
import { flag, integer, object, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const digest = { ...text, pattern: "^[a-f0-9]{64}$" };
const LOCKED = { "423": { description: "The vault is locked. Unlock it, then try again." } };
const position = object({ outcome: text, aDay: { ...integer, nullable: true, description: "How many a day. Null: no limit." }, sentence: text }, ["outcome", "aDay", "sentence"]);
const perKind = (value: object, description: string): object => ({ type: "object", additionalProperties: value, description });
const ownRules = {
  agentId: text,
  actions: perKind({ ...text, enum: ["ASK_FIRST", "NEVER"] }, "By kind of action. A kind that is missing follows the rules of the workspace. More than they allow cannot be written."),
  dailyLimits: perKind({ ...integer, minimum: 1 }, "By kind of action, without READ_ONLY: how many a day, at most as many as the workspace allows."),
  folder: { ...text, nullable: true, description: "The one folder inside the workspace whose files the agent may use. Null: no such rule." }
};
const agentRules = object({ ...ownRules, state: { ...text, enum: ["none", "signed", "refused"], description: "refused: AMC cannot check the file, and nothing runs for this agent. The rules in the answer are then the ones an owner saved last." },
  digest: { ...digest, nullable: true, description: "What the owner sends back as expected." }, savedBy: { ...text, nullable: true }, sentence: text,
  kinds: { type: "array", items: object({ actionClass: text, house: { ...position, description: "What holds for every agent." }, agent: { ...position, description: "What holds for this one." } }, ["actionClass", "house", "agent"]) } },
["agentId", "state", "digest", "actions", "dailyLimits", "folder", "savedBy", "sentence", "kinds"]);

export function rulesOperations(): Paths {
  const set = { ...text, enum: ["working", "previous"] };
  return protectedEndpoints("Workspace policy", [
    { method: "POST", path: "/policy/working-rules", summary: "Switch on the rules under which a yes works, or go back to the earlier ones",
      description: "Without approve the answer says what would change, and nothing is written. A signed-in owner sends the digest of that answer as approve to sign exactly those changes. A list of tools that somebody wrote stays, and so does every stricter value. Requires the Studio origin and session proof.",
      sessionOnly: true, nativeIntent: true, body: { ...object({ set, approve: digest }, ["set"]), additionalProperties: false },
      data: object({ signed: flag, set, digest, words: { ...stringList, description: "Every change in full sentences." },
        kinds: { type: "array", items: object({ actionClass: text, now: text, then: text, tools: stringList }, ["actionClass", "now", "then", "tools"]) },
        added: stringList, removed: stringList, openRequestsThatEnd: integer }, ["signed", "set", "digest", "words"]),
      responses: { "201": { description: "Signed. The data holds signed, set, digest, eventId and words." }, "400": { description: "Check the required fields and their values." },
        "409": { description: "Nothing was signed, or the switch stopped half-way. The code is RULES_CHANGED, NOTHING_TO_CHANGE, NO_WAY_BACK, RULES_NOT_TRUSTED or SWITCH_STOPPED." },
        ...LOCKED } },
    { method: "GET", path: "/policy/agent-rules", summary: "Read the stricter rules of one agent beside those of the workspace", query: { agentId: { ...text, description: "Without it: default." } }, data: agentRules,
      responses: { "404": { description: "AGENT_NOT_FOUND: there is no agent with this name here." }, "409": { description: "The signed records do not verify. Run amc verify all to see what is wrong." } } },
    { method: "POST", path: "/policy/agent-rules", summary: "Sign stricter rules for one agent",
      description: "Every field has to be there. Empty rules mean that only those of the workspace hold. expected is the digest of the answer the owner saw, or null when there was none. Requires the Studio origin and session proof.",
      sessionOnly: true, nativeIntent: true, body: { ...object({ ...ownRules, expected: { ...digest, nullable: true } }, ["agentId", "actions", "dailyLimits", "folder", "expected"]), additionalProperties: false },
      status: 201, data: agentRules,
      responses: { "400": { description: "Check the fields and their values. The code is LOOSER_THAN_HOUSE when a number is higher than that of the workspace, or FOLDER_OUTSIDE." }, "404": { description: "AGENT_NOT_FOUND: there is no agent with this name here." },
        "409": { description: "Nothing was saved, or the save stopped half-way. The code is RULES_CHANGED, RULES_NOT_TRUSTED or SAVE_STOPPED." }, ...LOCKED } }
  ]);
}
