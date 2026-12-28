/** /api/v1/mcp/servers/… in Studio's API description. src/api/mcpServerStepsRouter.ts and mcpServerAddRouter.ts answer it and docs/NATIVE_MCP.md explains it. */
import { flag, integer, object, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const sha256 = { ...text, pattern: "^[a-f0-9]{64}$", description: "The fingerprint of the settings that the person saw. When they are others now, nothing happens." };
const password = { ...text, format: "password", minLength: 1, maxLength: 1_024, description: "The owner's own password, checked again. It is never written down." };
const write = { sessionOnly: true, nativeIntent: true };
const refused = {
  "400": { description: "AMC did not understand the request." },
  "403": { description: "Not the owner at the computer where AMC runs, a wrong password, or records that do not verify." },
  "404": { description: "There is no saved program with this name." },
  "409": { description: "The settings changed meanwhile, the vault is locked, this folder has not allowed the program, the program is off in all folders, or AMC cannot read which programs are off in all folders." }
};

const word = { ...text, description: "The random word of the step before. It is good for ten minutes and for one use." };
const scope = { ...text, enum: ["user", "project"] }, saved = object({ saved: { ...text, description: "`user:notes` or `project:notes`" }, sha256 }, ["saved", "sha256"]);
const keyNames = { ...stringList, description: "Names of the keys that it gets, never a key." };
const filledIn = (more: Readonly<Record<string, object>>, needed: string[]) => ({ ...object({ name: text, scope, keys: keyNames, ...more }, ["name", "scope", "keys", ...needed]), additionalProperties: false });
const read = { type: "object", required: ["state"], properties: { state: { ...text, enum: ["tools", "unpinned", "sign-in", "failed"] }, word, seen: { ...text, description: "The fingerprint of what the program offers." },
  tools: { type: "array", items: { type: "object" } }, kinds: { type: "array", items: { type: "object" } }, why: text } };

const waiting = object({ state: { ...text, enum: ["start", "name", "open", "failed", "tools", "signed-in"] }, word, address: text, host: text, rights: stringList, more: flag, changed: flag, why: text }, ["state"]);

const place = { ...text, minLength: 1, maxLength: 200 };
const placeStep = { oneOf: [only({ give: { ...text, enum: ["folder"] }, place: { ...place, description: "A folder inside this workspace, such as Letters/2026" }, save: { ...flag, description: "False: only read. True: read and save." } }),
  only({ give: { ...text, enum: ["web"] }, place: { ...place, description: "One plain host name, such as clinic.example.org" } }),
  only({ take: { ...text, enum: ["folder", "web"] }, place: { ...place, description: "The place as the list names it, such as ./Letters/**" } })] };
const placeChange = object({ state: { ...text, enum: ["change", "already"] }, digest: sha256, diff: text, tools: stringList, gone: { ...stringList, description: "Tools that leave the list, because this was their last place." },
  still: { ...flag, description: "Another line of the list still covers the place." }, tried: { ...flag, description: "The rules of this folder only try such a call out." } }, ["state", "digest", "diff", "tools", "gone", "still", "tried"]);

export function mcpServersOperations(): Paths {
  return protectedEndpoints("MCP", [
    { method: "POST", path: "/mcp/servers/text", ...write, summary: "Read the tool programs in a pasted text", description: "Starts and saves nothing. A value that stands there for a key is left out of the answer.",
      body: only({ text }), responses: refused, data: object({ programs: { type: "array", items: { type: "object" } } }, ["programs"]) },
    { method: "POST", path: "/mcp/servers/plan", ...write, summary: "Check what a person filled in for a tool program, without starting it", responses: refused,
      body: { oneOf: [filledIn({ url: text }, ["url"]), filledIn({ command: text, args: stringList, notAKey: flag }, ["command", "args"]), saved] },
      data: object({ word, name: text, id: text, scope, saved: flag, runs: { type: "object" }, keys: { type: "array", items: { type: "object" } }, notes: stringList }, ["word", "name", "runs", "keys"]) },
    { method: "POST", path: "/mcp/servers/key", ...write, summary: "Save one key of a planned tool program", description: "The key goes into the encrypted key store and comes out in no answer and no record.",
      body: { ...object({ word, name: text, value: { ...text, format: "password" }, bearer: flag }, ["word", "name", "value"]), additionalProperties: false }, responses: refused, data: object({ saved: flag }, ["saved"]) },
    { method: "POST", path: "/mcp/servers/look", ...write, summary: "Start a planned tool program once and read its tools", body: { ...object({ word, password, unpinned: flag }, ["word", "password"]), additionalProperties: false },
      responses: { ...refused, "429": { description: "Too many wrong passwords. Retry-After says how many seconds to wait." } }, data: read },
    { method: "POST", path: "/mcp/servers/allow", ...write, summary: "Allow the chosen tools of a program in this folder", responses: refused,
      body: { ...object({ word, seen: text, tools: { type: "array", items: object({ name: text, kind: text, sure: flag }, ["name", "kind"]) }, pages: { ...flag, description: "Whether an AI may read the pages that the program offers. Left out, it stays as it was." } }, ["word", "seen", "tools"]), additionalProperties: false },
      data: object({ name: text, tools: integer, on: flag }, ["name", "tools", "on"]) },
    { method: "POST", path: "/mcp/servers/sign-in", ...write, summary: "Begin a sign-in to the service behind a tool program", body: { ...object({ word, tell: flag }, ["word"]), additionalProperties: false },
      description: "Gives back the address of the service that the person opens. With `tell`, AMC may tell the service its name and this computer's return address.", responses: refused, data: waiting },
    { method: "POST", path: "/mcp/servers/waiting", ...write, summary: "Ask how far a sign-in is, or stop it", description: "No answer holds the token or the code.",
      body: { ...object({ word, stop: flag }, ["word"]), additionalProperties: false }, responses: refused, data: waiting },
    { method: "POST", path: "/mcp/servers/place", ...write, summary: "Read what a folder or an address for agents would change in the signed list of tools", description: "Writes nothing.",
      body: only({ step: placeStep }), responses: refused, data: placeChange },
    { method: "POST", path: "/mcp/servers/place/sign", ...write, summary: "Sign exactly the change that was read", body: only({ step: placeStep, digest: { ...sha256, description: "The fingerprint of the list that the person saw. When it is another now, nothing happens." }, password }),
      responses: { ...refused, "429": { description: "Too many wrong passwords. Retry-After says how many seconds to wait." } }, data: placeChange },
    { method: "POST", path: "/mcp/servers/{name}/sign-out", ...write, summary: "Forget the sign-in to the service behind a saved tool program", description: "Calls nobody. When another program uses the same sign-in, it asks first.",
      body: { ...object({ sha256, sure: flag }, ["sha256"]), additionalProperties: false }, responses: refused,
      data: object({ state: { ...text, enum: ["signed-out", "asks", "not-signed-in"] }, others: stringList, recorded: flag }, ["state", "others"]) },
    { method: "GET", path: "/mcp/servers/{name}/uses", sessionOnly: true, summary: "Count what a tool program did in this folder in the last 30 days", description: "Counted from the signed record after it was checked. Reading signs nothing.", responses: refused,
      data: object({ days: integer, tools: { type: "array", items: object({ name: text, says: text }, ["name", "says"]) }, notes: { ...stringList, description: "Changes, chats that went on without it, and what could not be read." } }, ["days", "tools", "notes"]) },
    { method: "POST", path: "/mcp/servers/{name}/try", ...write, summary: "Start a saved tool program once and see whether it works",
      description: "The name is `user:notes` or `project:notes`. Only a program that this folder allows is started.", body: only({ sha256 }), responses: refused,
      data: object({ state: { ...text, enum: ["works", "changed", "sign-in", "failed", "not-allowed"] }, tools: integer, ms: integer,
        why: { ...text, description: "Why it did not start. The last words of the program can stand in it, with every hidden sign made visible and without its keys." } }, ["state"]) },
    { method: "POST", path: "/mcp/servers/{name}/offers", ...write, summary: "Ask an allowed tool program for its prepared requests and its allowed pages", description: "Starts the program once.", body: only({ sha256 }), responses: refused,
      data: object({ requests: { type: "array", items: object({ name: text, words: text, places: { type: "array", items: object({ name: text, words: text, required: flag }, ["name", "words", "required"]) } }, ["name", "words", "places"]) },
        pages: { type: "array", items: object({ uri: text, name: text }, ["uri", "name"]) }, closed: { ...flag, description: "It has pages, and nobody allowed them." } }, ["requests", "pages", "closed"]) },
    { method: "POST", path: "/mcp/servers/{name}/take", ...write, summary: "Take the text of one prepared request or one page for a message", description: "Give `request` with `given`, or `page`. The text comes back between marks, as the words of the program.",
      body: { oneOf: [only({ sha256, request: text, given: { type: "object", additionalProperties: text } }), only({ sha256, page: text })] }, responses: refused, data: object({ text }, ["text"]) },
    { method: "POST", path: "/mcp/servers/{name}/switch", ...write, summary: "Say whether each new chat in this folder starts a saved tool program", body: only({ sha256, to: { ...text, enum: ["on", "off", "must", "off-everywhere", "back"] } }),
      responses: refused, data: object({ use: { ...text, enum: ["on", "off", "must", "nowhere", "unknown"] } }, ["use"]) },
    { method: "POST", path: "/mcp/servers/{name}/timing", ...write, summary: "Change how long a saved tool program may take and when an AI gets its tools", description: "Signs the settings again. The program is not started, and its allowed tools stay the same.",
      body: only({ sha256, password, callSeconds: { type: "number", minimum: 1, maximum: 300 }, allSeconds: { type: "number", minimum: 1, maximum: 3_600, description: "Never below callSeconds." }, loading: { ...text, enum: ["always", "when-needed", "by-itself"] } }),
      responses: { ...refused, "429": { description: "Too many wrong passwords. Retry-After says how many seconds to wait." } }, data: object({ state: { ...text, enum: ["saved", "same"] }, sha256 }, ["state"]) },
    { method: "POST", path: "/mcp/servers/{name}/remove", ...write, summary: "Remove a saved tool program with its tools in this folder and its sign-in", body: only({ sha256, password }),
      responses: { ...refused, "429": { description: "Too many wrong passwords. Retry-After says how many seconds to wait." } },
      data: object({ removed: flag, tools: integer, signedOut: flag, keys: { ...stringList, description: "Names of the saved keys that it used. They are still there." } }, ["removed", "tools", "signedOut", "keys"]) }
  ]);
}
