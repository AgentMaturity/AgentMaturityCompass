/** /api/v1/surfaces in Studio's API description: the cards of the eight products and A4. src/api/surfacesRouter.ts answers them, and docs/CHAT_WITH_AN_AI.md explains them. */
import { SURFACES } from "../surfaces/card.js";
import { full, integer, list, object, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

const name = { ...text, enum: [...SURFACES] };
const card = full({
  surface: name, agentId: text,
  state: { ...text, enum: ["good", "look", "empty"], description: "good: nothing waits. look: something needs a person. empty: nothing was measured or made yet." },
  brief: { ...text, description: "At most four words for a list." }, says: { ...text, description: "The answer in one or two sentences." },
  facts: { ...list(full({ label: text, value: text })), maxItems: 6 },
  steps: { ...list(object({ label: text, command: { ...text, description: "What a person types after amc." }, page: { ...text, description: "The page of the console that does it." },
    run: { ...text, enum: ["score", "shield", "comply", "passport", "passport-file"], description: "AMC can do it from the chat. Afterwards read the card again. passport-file hands out the file (GET /passports/file)." },
    ai: { ...full({ provider: text, model: text }), description: "Only the test of Shield: the AI that gets the questions. Send it along as the ai of POST /assurance/run." } }, ["label"])), maxItems: 3 },
  page: { ...text, description: "The page of the console with everything about it." },
  at: { type: ["integer", "null"], description: "When it was measured, in milliseconds. Null: nothing was measured." }
});
const query = { agentId: { ...text, default: "default" }, view: { ...text, enum: ["counts"], description: "Ask for the numbers that can go to an AI." },
  ai: { ...text, maxLength: 300, description: "The AI of the open chat as company/name. Shield says then that it tests this one." },
  helpers: { ...text, enum: ["on", "off"], description: "Whether the open chat may send out helpers. Enforce says so." } }, responses = { "400": { description: "AMC did not understand the request." }, "404": { description: "The workspace has no agent with this name." } };
const about = "Reading measures nothing and changes nothing. An owner and an auditor see everything on a card. Everybody else gets counts.";

export const surfacesOperations = (): Paths => protectedEndpoints("Products", [
  { method: "GET", path: "/surfaces", summary: "Read what the eight products and A4 say about an agent", description: about, query, data: full({ cards: list(card) }), responses },
  { method: "GET", path: "/surfaces/{surface}", summary: "Read what one of them says about an agent", description: about, query, data: full({ card }), responses, parameters: { surface: name } }
]);
