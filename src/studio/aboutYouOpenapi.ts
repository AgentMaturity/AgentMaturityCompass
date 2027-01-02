/** /api/v1/about-you in Studio's API description. src/api/aboutYouRouter.ts answers it and docs/ABOUT_YOU.md explains it. */
import { ABOUT_YOU_KINDS, ABOUT_YOU_LIMITS, WORK_KINDS } from "../you/aboutYouStore.js";
import { flag, integer, object, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

type Properties = Record<string, object>;
/** Every field is there. */
const full = (properties: Properties) => object(properties, Object.keys(properties));
/** A request with another field is refused. */
const only = (properties: Properties, required: string[] = Object.keys(properties)) => ({ ...object(properties, required), additionalProperties: false });
const some = (properties: Properties) => ({ ...only(properties, []), minProperties: 1 });
const list = (items: object, maxItems?: number) => ({ type: "array", items, ...(maxItems === undefined ? {} : { maxItems }) });
const orNull = { type: ["string", "null"] };
const id = { ...text, pattern: "^[a-f0-9]{32}$" };
const kind = { ...text, enum: [...ABOUT_YOU_KINDS] };
const sentence = { ...text, minLength: 1, description: `At most ${ABOUT_YOU_LIMITS.lineCharacters} characters. Words with an address, a number or a key that points to a person are refused.` };
const choice = only({ provider: text, model: text });
const inMenu = only({ provider: text, model: text, called: { ...text, minLength: 1, maxLength: 40, description: "The person's own name for this AI. No AI and no record of a chat gets it." } }, ["provider", "model"]);
const byWork = (value: object) => some(Object.fromEntries(WORK_KINDS.map(work => [work, value])));
const newLine = only({ kind, text: sentence });
const newList = (item: object) => only({ was: list(item, 40), is: list(item, 40) });

const view = {
  on: flag, everywhere: { ...flag, description: "Whether these lines count in every folder of this computer, and not for one account only." }, allowed: flag, reason: { ...orNull, description: "Why no AI gets the lines here, or only an AI on this computer does." }, damaged: flag,
  lines: list(full({ id, number: { ...integer, description: "The number in amc me. It stays with the line, so the list can have gaps." }, kind, text, on: flag, from: { ...text, enum: ["you", "asked", "brought"] }, because: orNull,
    assistant: { ...orNull, description: "The name of the assistant a line was brought from." }, at: { ...text, format: "date-time" }, checked: { ...orNull, description: "The last day on which the person said that the line is still true." } })),
  always: { anyOf: [full({ text, on: flag, at: { ...text, format: "date-time" } }), { type: "null" }], description: "The person's own text for every AI, null when there is none." },
  way: { anyOf: [full({ name: text, text, at: { ...text, format: "date-time" } }), { type: "null" }], description: "The person's own way of answering, null when there is none. Only a chat with the setting chat.style on own brings it, so goesAlong leaves it out." },
  goesAlong: { anyOf: [full({ text, lines: integer, characters: integer }), { type: "null" }],
    description: "Word for word what goes along with a message now, null when nothing does. A line of the kind tools stays with AMC. characters counts the lines and not the words AMC puts before them. An AI of a company with gets false in companies gets none of it." },
  notice: { ...flag, description: "Whether AMC counts which buttons the person presses." },
  noticed: list(full({ signal: text, count: integer, chats: integer, kind, text, because: text, ask: { ...id, description: "The number of the question that waits for an answer." } })),
  order: list(inMenu), work: object(Object.fromEntries(WORK_KINDS.map(work => [work, choice]))), hiddenFrom: stringList,
  companies: list(full({ name: text, ais: stringList,
    gets: { ...flag, description: "Whether hiddenFrom leaves the lines to the AIs of this company. It stays true during a pause and where allowed is false: goesAlong says what goes along now." } })),
  limits: full({ lines: integer, lineCharacters: integer, onCharacters: integer, textCharacters: integer, wayNameCharacters: integer, wayCharacters: integer })
};
const changed = full({ ...view, added: { ...stringList, description: "The numbers of the lines this request added." } });
const refused = {
  "400": { description: "The request or its words cannot be kept. The error says why." },
  "409": { description: "A limit is reached, the words are there already, a list changed after the page had read it, or AMC cannot use the file. The error says which." },
  "503": { description: "Another window is saving the lines. Try again." }
};
const missing = { "404": { description: "It is not there any more." } };
const write = { sessionOnly: true, nativeIntent: true, data: changed, responses: refused };

export function aboutYouOperations(): Paths {
  return protectedEndpoints("About you", [
    { method: "GET", path: "/about-you", summary: "Read what AMC keeps about the signed-in person", data: full(view),
      description: "Always the own file of the person who signed in. No role reads the file of somebody else. The admin token and the demo read an empty one." },
    { method: "PATCH", path: "/about-you", ...write, summary: "Pause the lines, stop the counting, hide the lines from AI companies, or set the first choices",
      description: "hiddenFrom and order take the whole new list as is, and the list that the page had read as was. When that is not the list of now, nothing changes. work changes the kinds it names, and null takes the choice for a kind away. Two AIs never have one name, and no AI gets the name of another one.",
      body: some({ on: flag, notice: flag, hiddenFrom: newList(text), order: newList(inMenu), work: byWork({ anyOf: [choice, { type: "null" }] }) }) },
    { method: "DELETE", path: "/about-you", ...write, summary: "Delete everything AMC keeps about the signed-in person",
      description: "Only hiddenFrom stays, so that no company reads again without a new yes. Signed records of old chats keep the words that the AI was given.", body: only({ confirmed: { const: true } }) },
    { method: "PUT", path: "/about-you/always", ...write, summary: "Write one text for every AI, or switch it on or off",
      description: "Line breaks stay. New words switch the text on. An empty text takes it away. When a line holds what looks like a key, a password or an address, nothing changes and the error names the line, never its words.",
      body: some({ text: { ...text, description: `At most ${ABOUT_YOU_LIMITS.textCharacters} characters.` }, on: flag }), responses: { ...refused, ...missing } },
    { method: "PUT", path: "/about-you/way", ...write, summary: "Write the person's own way of answering",
      description: "Line breaks stay. An empty text takes it away: a chat that chose it goes on in the normal way. The name goes to no AI and into no record. The words go through the same check as the text for every AI.",
      body: only({ name: { ...text, description: `At most ${ABOUT_YOU_LIMITS.wayNameCharacters} characters.` }, text: { ...text, description: `At most ${ABOUT_YOU_LIMITS.wayCharacters} characters.` } }, ["text"]) },
    { method: "POST", path: "/about-you/lines", ...write, summary: "Keep one line, or several together or none of them",
      description: "Words that are there already are switched on and not kept twice. With text alone, AMC finds the kind, and more characters than a line takes go to the end of the text for every AI. That is refused while the person paused everything.",
      body: { oneOf: [newLine, only({ text }), only({ lines: { ...list(newLine, ABOUT_YOU_LIMITS.lines), minItems: 1 }, from: { ...text, enum: ["you", "brought"], default: "you" },
        assistant: { ...text, pattern: "^[a-z0-9][a-z0-9._-]{0,63}$", description: "Only with brought: the assistant, for example claude-code or codex." } }, ["lines"])] } },
    { method: "PATCH", path: "/about-you/lines/{id}", ...write, parameters: { id }, summary: "Change the words of a line, switch it on or off, or say that it is still true",
      description: "With new words the line is the person's own, from that day. The words of another line are refused.",
      body: some({ text: sentence, on: flag, stillTrue: { const: true } }), responses: { ...refused, ...missing } },
    { method: "DELETE", path: "/about-you/lines/{id}", ...write, parameters: { id }, summary: "Delete a line",
      body: only({}), bodyOptional: true, responses: { ...refused, ...missing } },
    { method: "POST", path: "/about-you/signals", nativeIntent: true, summary: "Count one press of a button under an answer",
      description: "AMC keeps the button and the chat, never words of it. The answer holds a question when the same button was pressed in enough chats. AMC asks it once. Until the person answers, it stands in noticed.",
      body: only({ signal: { ...text, description: "answers.shorter, answers.simpler, answers.steps, answers.table, language.<two letters, for example de> or work.<kind>.<AI>" }, chat: text }),
      data: full({ ask: { anyOf: [full({ id, kind, text, chats: integer }), { type: "null" }] } }),
      responses: { ...refused, "404": { description: "This chat is not one of the signed-in person." } } },
    { method: "POST", path: "/about-you/asked/{id}", ...write, parameters: { id }, summary: "Answer a question with yes or no",
      description: "The answer counts until the person deletes everything.",
      body: { oneOf: [only({ answer: { const: "yes" }, text: sentence }, ["answer"]), only({ answer: { const: "no" } })] }, responses: { ...refused, ...missing } },
    { method: "GET", path: "/about-you/ais", summary: "Read how the AIs did in the signed-in person's own chats",
      description: "Counted from signed records only. AMC names no winner.",
      data: full({ takenKnown: { ...flag, description: "False: AMC cannot check which answers were taken." },
        harder: { ...full({ asked: integer, taken: integer }), description: "How often the same AI answered twice, once thinking harder, and how often the person took the harder answer. These do not count below." },
        ais: list(full({ provider: text, model: text, answers: integer, noAnswer: { ...integer, description: "Requests that failed or that somebody stopped." },
          waitMs: { type: ["number", "null"], description: "The median time to the end of an answer." }, usd: { type: ["number", "null"] }, estimate: flag, unknownRequests: integer,
          chats: { ...list(full({ chat: text, at: integer }), 5), description: "The newest chats with this AI that are still in the list." },
          asked: { ...integer, description: "How often this model gave one of two answers side by side." }, taken: { ...integer, description: "How often the person took its answer." } })) }),
      responses: { "409": { description: "AMC cannot check its records, so there are no numbers." } } },
    { method: "POST", path: "/about-you/ais", nativeIntent: true, summary: "Record which of two answers the person took",
      description: "Both are chats of the signed-in person. AMC signs the two chats and the names of their AIs, and no words.",
      body: only({ took: text, left: text }), data: full({ counted: flag }),
      responses: { "404": { description: "A chat is not one of the signed-in person." }, "409": { description: "These are not two answers to choose from." } } },
    { method: "GET", path: "/about-you/used", query: { chat: text }, summary: "Read the last four chats that used your note or the lines sent in one chat",
      description: "Read from the signed record of the chat. The kind text is the text for every AI, and way the own way of answering. A line stays in the chat, so the AI reads it again with every later message. text is null when the words of the record were removed.",
      data: { oneOf: [full({ turns: list(full({ turn: integer, lines: list(full({ id, kind, text: orNull })) })) }),
        full({ chats: list(full({ chat: text, at: integer, kinds: stringList }), 4) })] },
      responses: { "404": { description: "This chat is not one of the signed-in person." }, "409": { description: "AMC cannot confirm the record of this chat." } } }
  ]);
}
