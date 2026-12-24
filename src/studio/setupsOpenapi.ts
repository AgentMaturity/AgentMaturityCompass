/** /api/v1/setups in Studio's API description. src/api/setupsRouter.ts answers it and docs/HELPERS.md explains it. */
import { EFFORT_LEVELS } from "../llm/reasoningParams.js";
import { SETUP_ASKING } from "../presets/agentPresets.js";
import { flag, full, list, object, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const orNull = (description: string) => ({ type: ["string", "null"], description }), numberOrNull = { type: ["integer", "null"] };
const seen = { ...text, pattern: "^([a-f0-9]{64})?$", description: "The fingerprint of the list that the person saw, empty when there was none." };
const name = { ...text, description: "The name of the set-up." }, asking = { type: ["string", "null"], enum: [...SETUP_ASKING, null], description: "When a person is asked. Null: as in every other chat." };
const setup = { ...object({ name, about: text, fingerprint: text, provider: text, model: orNull("Null for the stand-in without an AI."), tools: { ...text, enum: ["none", "workspace"] },
  toolNames: { type: ["array", "null"], items: text }, toolsDigest: orNull("The signed list of tools that the names come from."), maxSteps: numberOrNull, maxTokens: numberOrNull, asking,
  settings: { type: "object", description: "Its choices by the name of the setting." }, words: orNull("What the AI is told. Only an owner gets it.") },
["name", "about", "fingerprint", "provider", "model", "tools", "toolNames", "toolsDigest", "maxSteps", "maxTokens", "asking", "settings"]), additionalProperties: false };
const state = full({ seen, damaged: orNull("Why AMC cannot use the list."), setups: list(setup), terminal: { ...stringList, description: "Set-ups that work only in the terminal." } });
const form = only({ name, about: text, words: text, provider: text, model: orNull("The name of the model."), folder: { ...flag, description: "Whether it may use the folder of the workspace." },
  tools: { type: ["array", "null"], items: text, description: "Null: all tools of the signed list." }, asking: { ...text, enum: [...SETUP_ASKING] }, steps: numberOrNull, effort: { type: ["string", "null"], enum: [...EFFORT_LEVELS, null] },
  helpers: { oneOf: [{ type: "null" }, only({ atOnce: { type: "integer", minimum: 1, maximum: 8 }, minutes: { type: "integer", minimum: 1, maximum: 59 }, may: { ...text, enum: ["read", "chat"] } })] }, replaces: orNull("The name of the one that changes.") });
const write = { method: "POST" as const, sessionOnly: true, nativeIntent: true, responses: {
  "400": { description: "AMC cannot use one of the values." }, "403": { description: "Not an owner who signed in here, or records that do not verify." },
  "409": { description: "The name is taken, the AI is not connected, or the list changed while the person was reading." } } };

export function setupsOperations(): Paths {
  return protectedEndpoints("Helpers", [
    { method: "GET", path: "/setups", sessionOnly: true, summary: "Read the set-ups that a chat can start with", data: state },
    { ...write, path: "/setups", summary: "Look at a new or changed set-up, or sign it", description: "Without approve AMC writes nothing. It answers with the entry and the fingerprint of the list as it will be.",
      data: { oneOf: [full({ name: text, fingerprint: text, text }), state] }, body: { ...object({ seen, setup: form, approve: { ...text, description: "The fingerprint that the person looked at." } }, ["seen", "setup"]), additionalProperties: false } },
    { ...write, path: "/setups/remove", summary: "Remove a set-up", description: "A chat that began with it keeps its record and cannot go on.", data: state, body: only({ seen, name }) }
  ]);
}
