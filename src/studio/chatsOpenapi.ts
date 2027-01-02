/** /api/v1/chats in Studio's API description. src/api/chatsRouter.ts answers it and docs/CHATS.md explains it. */
import { full, integer, object, only, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

const away = { ...integer, minimum: 0, description: "The number of messages when the person put the chat away. A new message brings it back." };
const seen = { ...integer, minimum: 0, description: "The number of messages whose answer the person had on the screen. Only while an answer is written or was not read yet." };
const back = { ...integer, minimum: 0, description: "The number of messages when the person brought back a chat that was put away because of its age." };
const project = { type: "string", description: "The project that the person counts the chat to. Up to 80 letters, with secrets hidden." };
const marks = { type: "object", additionalProperties: object({ away, pinned: { const: true, description: "The chat stands at the top of the list." }, seen, back, project }), description: "By the number of the chat. A chat without a mark is not here." };
const kept = { "404": { description: "The person has no such chat." }, "409": { description: "A rule, a legal hold, or the record of work keeps the words, or the chat is still open. The answer says which. AMC deleted nothing." } };
const number = { ...text, description: "The number of the chat, as the list of chats gives it." };
const session = { ...text, description: "The number of the chat, as the list of the terminal gives it." };
const positive = { ...integer, minimum: 1 };
export const answersLeftOutSchema = { type: "array", items: { oneOf: [only({ message: positive, count: positive }),
  only({ message: positive, count: { ...integer, minimum: 0 }, shortForm: { const: true } })] },
  description: "How many earlier answers the AI left out to make room for each message. The record keeps them all." };
const row = full({ number: session, name: text, ai: { anyOf: [full({ provider: text, model: { type: ["string", "null"] } }), { type: "null" }] }, at: integer, messages: integer,
  state: { ...text, enum: ["open", "busy", "stopped", "closed"], description: "busy: it is open in a terminal. stopped: its last answer was cut off. closed: it takes no more messages." } });
const notHere = { "404": { description: "The person has no such chat of the terminal, or it goes on in the browser already." } };
const nobody = { "403": { description: "Nobody signed in at this computer." } };
const broken = { "409": { description: "The record of the folder does not check out, so AMC reads no chat of the terminal." } };

const old = { ...text, description: "The number of the old chat, as the list gives it." }, bool = { type: "boolean" };
const oldRow = { program: { ...text, enum: ["claude-code", "codex", "pi", "chatgpt", "claude"] }, title: text, at: { ...integer, description: "When the last message was written. 0: the file does not say." }, folder: text, cut: { ...bool, description: "The beginning was too long and is not here." } };
const oldTurns = { type: "array", items: full({ who: { ...text, enum: ["you", "ai"] }, text }) };
const oldList = full({ ...oldRow, id: old, turns: integer, bytes: integer, brought: integer });

export function chatsOperations(): Paths {
  return protectedEndpoints("Chats", [
    { method: "GET", path: "/chats/marks", summary: "Read how the signed-in person sorted their chats", sessionOnly: true, query: { agentId: text },
      data: full({ marks, closed: { ...integer, description: "How many of the person's chats with this agent are closed for good." },
        problem: { type: ["string", "null"], description: "Why AMC cannot use the marks." } }), responses: nobody },
    { method: "POST", path: "/chats/marks", summary: "Put chats away, bring them back, pin them, mark them as unread or give them a project", sessionOnly: true, nativeIntent: true, data: full({ marks }),
      description: "Changes up to 200 chats together. null takes a mark off. The chats themselves do not change, and nothing is signed.",
      body: only({ chats: { type: "object", minProperties: 1, maxProperties: 200, additionalProperties: object({ away: { type: ["integer", "null"], minimum: 0 }, pinned: { enum: [true, null] }, seen: { type: ["integer", "null"], minimum: 0 }, back: { type: ["integer", "null"], minimum: 0 }, project: { type: ["string", "null"] } }) } }),
      responses: { ...nobody, "400": { description: "AMC did not understand the change. Nothing changed." },
        "409": { description: "AMC cannot change the file, or it holds 2,000 marks." }, "503": { description: "Another window is changing the marks. Try again." } } },
    { method: "GET", path: "/chats/brought", summary: "List the old chats that the person brought over from other programs", sessionOnly: true,
      description: "AMC did not record these chats. Nothing here is signed, and no AI gets a word of them by itself.",
      data: full({ chats: { type: "array", items: oldList }, problem: { type: ["string", "null"], description: "Why AMC cannot show them." } }), responses: nobody },
    { method: "GET", path: "/chats/brought/{old}", parameters: { old }, summary: "Read one old chat", sessionOnly: true, data: full({ chat: oldList, turns: oldTurns }),
      responses: { ...nobody, "404": { description: "The person has no such old chat." }, "409": { description: "AMC cannot read its words." } } },
    { method: "POST", path: "/chats/brought", summary: "Keep old chats that the page read out of a file", sessionOnly: true, nativeIntent: true, data: full({ brought: integer }),
      description: "Up to 200 at once. A chat with the same program and source is replaced. AMC hides keys and passwords that it recognizes.",
      body: only({ chats: { type: "array", minItems: 1, maxItems: 200, items: full({ ...oldRow, source: { ...text, description: "The number of the chat in the other program." }, turns: oldTurns }) } }),
      responses: { ...nobody, "409": { description: "There is no room for more, or AMC cannot change the list." }, "413": { description: "This is too much at once." } } },
    { method: "POST", path: "/chats/brought/search", summary: "Find words in the old chats", sessionOnly: true, nativeIntent: true, body: only({ words: text }),
      data: full({ hits: { type: "array", items: full({ id: old, said: { ...text, description: "The words around the first place. Empty when only the name fits." } }) } }), responses: nobody },
    { method: "POST", path: "/chats/brought/delete", summary: "Delete old chats for good", sessionOnly: true, nativeIntent: true, data: full({ deleted: integer }),
      body: only({ confirmed: { const: true }, chats: { type: "array", minItems: 1, maxItems: 1000, items: old } }), responses: { ...nobody, "409": { description: "AMC cannot change the list." } } },
    { method: "GET", path: "/chats/{number}/page", parameters: { number }, summary: "Save a whole chat with every word, for somebody who checks it", sessionOnly: true, query: { agentId: text, as: { ...text, enum: ["html", "json"] } },
      description: "What amc session export writes with --include-content --decrypt-content: the words stand in clear, with keys and passwords hidden that AMC recognizes. Takes the number of a chat of the browser or of the terminal.",
      data: full({ text: { ...text, description: "The file. amc session verify-export takes it only byte for byte as it stands here." },
        fingerprint: { ...text, description: "For --expect-monitor. Hand it over on another way than the file." },
        cut: { ...integer, description: "Parts with something hidden or shortened. The check needs --accept-unverifiable-content for them." },
        missing: { ...integer, description: "Parts whose words AMC could not read." } }),
      responses: { ...nobody, "400": { description: "as is missing or something else." }, "404": { description: "The person has no such chat." },
        "409": { description: "The rules of the folder keep the record encrypted, its check failed, or the words are gone or locked. The answer says which." } } },
    { method: "GET", path: "/chats/{number}/delete-words", parameters: { number }, summary: "Ask whether AMC can delete the words of a chat", sessionOnly: true, query: { agentId: text },
      description: "Changes nothing. The question names the chats that can hold the same words.",
      data: full({ question: { ...text, description: "What the person has to know before they say yes." },
        copies: { type: "array", items: full({ number: text, name: text }), description: "The chats of the list that can hold the same words." },
        unlisted: { type: "boolean", description: "Another copy, which is not in this list, can hold them too." } }), responses: { ...nobody, ...kept } },
    { method: "POST", path: "/chats/{number}/delete-words", parameters: { number }, summary: "Delete the words of a chat that is closed for good", sessionOnly: true, nativeIntent: true, query: { agentId: text },
      description: "The words and their files go for good. A signed note stays, with the number of the chat, the number of messages, the time and the account.",
      body: only({ confirmed: { type: "boolean", const: true } }), data: full({ messages: integer }),
      responses: { ...nobody, ...kept, "400": { description: "Without a clear yes AMC deletes nothing." }, "500": { description: "AMC did not get to the end. The answer says whether words can be gone." } } },
    { method: "GET", path: "/chats/terminal", summary: "List the chats that were begun in the terminal", sessionOnly: true, query: { agentId: text },
      description: "Only where one account is active: the record of such a chat does not say who wrote it. Reads all records of the workspace, so ask once and not again and again.",
      data: object({ chats: { type: "array", items: row }, notes: { type: "array", items: { ...text, description: "What the person should know about chats that are not here." } },
        readFolders: { type: "object", additionalProperties: text, description: "By chat number, the name of the last other folder read in a visible chat of this agent." } }, ["chats", "notes"]), responses: { ...nobody, ...broken } },
    { method: "GET", path: "/chats/terminal/{session}", parameters: { session }, summary: "Read a chat of the terminal", sessionOnly: true, query: { agentId: text },
      data: object({ chat: row, events: { type: "array", items: { type: "object" }, description: "As the events of a native task." }, droppedEvents: integer,
        memory: full({ answersLeftOut: answersLeftOutSchema }) }, ["chat", "events", "droppedEvents"]), responses: { ...nobody, ...notHere, ...broken } },
    { method: "POST", path: "/chats/terminal/{session}/go-on", parameters: { session }, summary: "Go on with a chat of the terminal in a new chat", sessionOnly: true, nativeIntent: true, query: { agentId: text },
      description: "Copies the whole conversation with its steps, for the same AI. The chat of the terminal does not change. The same clientRequestId gives the same copy.", status: 202,
      body: only({ clientRequestId: { ...text, format: "uuid" } }), data: { type: "object", description: "The new chat, as a native task." },
      responses: { ...nobody, ...notHere, "409": { description: "The chat is open in a terminal, was cut off, has an AI that works only there, or holds something that AMC cannot copy, or the record of the folder does not check out. AMC copied nothing." } } },
    { method: "POST", path: "/chats/search", summary: "Find words in what was said in the person's own chats", sessionOnly: true, nativeIntent: true, query: { agentId: text, everyAgent: { ...text, enum: ["true"], description: "The person's chats with every agent." } },
      description: "Looks for about three seconds, the newest chat first, and keeps nothing of the search. To go on, send the same words with after.",
      body: { ...object({ words: { ...text, minLength: 2, maxLength: 200 }, after: { ...text, description: "The value of after in the answer before." } }, ["words"]), additionalProperties: false },
      data: full({ hits: { type: "array", items: object({ number: text, name: text, at: integer, agentId: text, line: { ...text, description: "Up to 160 characters around the words, with secrets hidden." },
        readFolder: { ...text, description: "The name of another folder read in this chat, while it is still open to the agent." } }, ["number", "name", "at", "agentId", "line"]) },
        after: { type: ["string", "null"], description: "Set when the time was over before all chats were looked at." },
        unread: { ...integer, description: "How many chats held words that AMC could not read." } }),
      responses: { ...nobody, ...broken, "400": { description: "Fewer than 2 or more than 200 letters." } } }
  ]);
}
