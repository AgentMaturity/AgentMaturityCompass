/** The rules an owner signs in the browser (api/rulesRouter.ts), for the API reference. */
import { STUDIO_LOCAL_PROVIDERS, STUDIO_KEY_PROVIDERS } from "../llm/studioProviders.js";
import { full, jsonContent, only, list, flag, integer, object, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const digest = { ...text, pattern: "^[a-f0-9]{64}$" };
const nullableText = { ...text, nullable: true };
const provider = { ...text, enum: [...STUDIO_KEY_PROVIDERS, ...STUDIO_LOCAL_PROVIDERS] };
export const aiDeclarations = { ...list({ ...object({ provider, jurisdiction: { ...text, pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$" },
  basis: only({ kind: { ...text, enum: ["contract", "decision", "other"] }, reference: { ...text, minLength: 1, maxLength: 200 },
    reviewedBy: { ...text, minLength: 1, maxLength: 120 } }) }, ["provider", "jurisdiction"]), additionalProperties: false }),
  maxItems: 16, description: "Each AI at most once. A company in another place needs a basis. AMC supplies the address." };
const addresses = { address: { ...text, description: "The server, with its port and path. Absent: the usual address, and it did not change." },
  addressBefore: { ...text, description: "After a change of the address: the one that the signed list names." } };
const aiRows = list(object({ id: text, name: text, provider: nullableText, place: nullableText, basisKind: nullableText,
  onThisComputer: flag, addressChange: text, reference: text, reviewedBy: text, ...addresses }, ["id", "name", "provider", "place", "basisKind", "onThisComputer"]));
const approvalRequestId = { ...text, pattern: "^apprreq_[a-f0-9]{32}$" };
const pins = { expectedRegistrySha256: digest, clientRequestId: { ...text, pattern: "^[A-Za-z0-9_-]{8,128}$" } };
const waiting = { ...full({ approvalRequestId, askedBy: text, ais: aiRows, added: stringList, removed: stringList,
  status: { ...text, enum: ["PENDING", "QUORUM_MET", "DENIED", "EXPIRED"] }, yes: integer, needed: integer, note: nullableText }), nullable: true };
const allowed = full({ state: { ...text, enum: ["none", "ready", "byHand", "held"] }, place: nullableText,
  registrySha256: { ...digest, nullable: true }, vocabulary: stringList, practice: flag, deviceModel: nullableText, canChange: flag,
  ais: aiRows, waiting, needsYes: flag,
  choices: list(object({ provider, name: text, allowed: flag, onThisComputer: flag, project: flag, ...addresses }, ["provider", "name", "allowed", "onThisComputer", "project"])) });
const pending = { description: "The current list still applies. Read waiting for the request and votes.",
  content: jsonContent(full({ ok: { const: true }, data: allowed })) };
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
  const set = { oneOf: [{ ...text, enum: ["working", "previous"] }, { ...object({ kind: { ...text, enum: ["NETWORK_EXTERNAL"] }, forReal: flag, why: { ...text, maxLength: 500 }, reviewBy: { ...text, format: "date" } }, ["kind", "forReal"]), additionalProperties: false }],
    description: "working: the rules under which a yes works. previous: those before the last switch. An object: whether a yes lets this one kind run for real, with a note. A note that is left out goes away. The other kinds have no switch here." };
  return protectedEndpoints("Workspace policy", [
    { method: "GET", path: "/policy/allowed-ais", summary: "See which AIs the workspace permits",
      description: "Only a person who can change the list sees the transfer reference and who checked it. needsYes means a plan is active.",
      sessionOnly: true, query: { project: { ...text, pattern: "^[a-zA-Z0-9_-]{1,128}$" } }, data: allowed,
      responses: { "400": { description: "Check the project name." }, "409": { description: "Could not read these settings." } } },
    { method: "POST", path: "/policy/allowed-ais", summary: "Replace the AIs on a list signed in Studio",
      description: "A direct local owner may remove AIs immediately. With a plan active, additions or changes need at least two other people. After approval, send the request ID and the original registry digest. The storage place, practice AI and built-in example stay unchanged.",
      sessionOnly: true, nativeIntent: true, requireOrigin: true, body: { oneOf: [{ ...object({ ...pins, ais: aiDeclarations,
        addresses: perKind(text, "By AI: the address that the last answer gave for it. Leave out an AI without one. When an AI stands elsewhere by now, AMC saves nothing.") },
        [...Object.keys(pins), "ais"]), additionalProperties: false },
        only({ ...pins, approvalRequestId })] }, data: allowed,
      responses: { "202": pending, "400": { description: "Invalid declaration or missing transfer basis." },
        "409": { description: "AI_LIST_CHANGED, AI_LIST_MANUAL, AI_REVIEW_OPEN, AI_REVIEW_REQUIRED or an unconfirmed change." }, ...LOCKED } },
    { method: "POST", path: "/policy/working-rules", summary: "Switch on the rules under which a yes works, or go back to the earlier ones",
      description: "Without approve the answer says what would change, and nothing is written. A signed-in owner sends the digest of that answer as approve to sign exactly those changes. A list of tools that somebody wrote stays, and so does every stricter value. Requires the Studio origin and session proof.",
      sessionOnly: true, nativeIntent: true, body: { ...object({ set, approve: digest }, ["set"]), additionalProperties: false },
      data: object({ signed: flag, set, digest, words: { ...stringList, description: "Every change in full sentences." },
        kinds: { type: "array", items: object({ actionClass: text, now: text, then: text, tools: stringList }, ["actionClass", "now", "then", "tools"]) },
        added: stringList, removed: stringList, openRequestsThatEnd: integer }, ["signed", "set", "digest", "words"]),
      responses: { "201": { description: "Signed. The data holds signed, set, digest, eventId and words." }, "400": { description: "Check the required fields and their values." },
        "409": { description: "Nothing was signed, or the switch stopped half-way. The code is RULES_CHANGED, NOTHING_TO_CHANGE, NO_SWITCH_HERE, NO_WAY_BACK, RULES_NOT_TRUSTED or SWITCH_STOPPED." },
        ...LOCKED } },
    { method: "POST", path: "/policy/signatures", summary: "Ask for a signature at one more kind of act",
      description: "Only an owner who signed in at this computer, with the password once more. It adds acts that need no signature yet and changes no other rule. expected is signatures.digest of the house rules, or null. The answer is signatures of the house rules as they are then.",
      sessionOnly: true, nativeIntent: true, status: 201, body: { ...object({ add: stringList, meanings: stringList, expected: { ...digest, nullable: true }, password: text }, ["add", "meanings", "expected", "password"]), additionalProperties: false },
      data: object({ state: text, digest: { ...digest, nullable: true }, setOn: { type: ["string", "null"] }, meanings: { type: "array", items: object({ id: text, label: text }) },
        acts: { type: "array", items: object({ select: text, what: text, needs: flag, meanings: stringList, roles: { type: ["array", "null"], items: text }, organisation: flag, byKind: { type: ["string", "null"] } }) } }),
      responses: { "403": { description: "PASSWORD_WRONG, ACCOUNT_NEEDED or READ_ONLY. Nothing was changed." }, "409": { description: "RULES_CHANGED, RULES_NOT_TRUSTED, SIGNATURE_STANDS, NOBODY_COULD_SIGN, SIGNING_RULES_REFUSED or SIGNING_RULES_STOPPED." },
        "429": { description: "TOO_MANY_TRIES: wait, then try again." }, ...LOCKED } },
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
