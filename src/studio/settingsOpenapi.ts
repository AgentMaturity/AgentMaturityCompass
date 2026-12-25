/** /api/v1/settings and /api/v1/policy/settings in Studio's API description. src/api/settingsRouter.ts and keptSettingsRouter.ts answer them, and docs/SETTINGS.md explains them. */
import { SETTING_IDS } from "../settings/register.js";
import { flag, object, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

const full = (properties: Record<string, object>) => object(properties, Object.keys(properties));
const list = (items: object) => ({ type: "array", items });
const value = { description: "A yes or no, a number, words, a list of words, or words by name. The control says which." };
const words = {
  id: { ...text, enum: [...SETTING_IDS] }, group: text, title: text, help: text, careful: text, asks: { ...text, description: "What to ask the person before anything but the default is kept." }, find: text, value, takesEffect: text,
  reads: { type: "object", additionalProperties: text, description: "The words that a choice sends to an AI, by the name of the choice." },
  own: { ...full({ written: flag, note: { type: ["string", "null"], description: "Why the words stay out of the chats." } }), description: "Only for a setting with a choice that the person writes: whether it is written." },
  pro: { const: true }, page: { const: true }, chat: { const: true, description: "One chat can have its own value." },
  control: object({ kind: { ...text, enum: ["switch", "choice", "number", "text", "list", "map"] }, default: value }, ["kind", "default"])
};
const always = ["id", "group", "title", "help", "value", "from", "takesEffect", "control"];
const setting = object({ ...words,
  from: { ...text, enum: ["default", "you", "organisation"], description: "organisation: the administrator of this computer set it, so it cannot be changed here." },
  start: { ...value, description: "What the administrator of this computer chose to begin with. It stands in the place of control.default, and the person may change it. Absent: control.default counts." },
  offered: { ...list(value), description: "The entries that make sense for this person now." },
  note: { ...text, description: "Why there is nothing to choose yet." }
}, always);
const chatSetting = object({ ...words,
  from: { ...text, enum: ["default", "you", "organisation", "ai"], description: "ai: this AI works no other way in this chat." },
  offered: { ...list(value), description: "The values this AI takes, for a setting that depends on the AI." },
  known: { ...list(value), description: "The ones among them that the person's usual choice may use. Another one counts only when it is chosen for the chat." },
  highest: { ...value, description: "The highest value that the owner or the organisation allows, when that is less than the AI can do. A chat that holds more goes on with this one." },
  usual: { ...value, description: "The value the AI takes by itself when nobody chooses one, where its company names it." },
  forAi: { const: true, description: "The person keeps this value for this one AI (ai.effort)." },
  note: { ...text, description: "Why a value is missing, or why the usual choice does not count here." }
}, always);
const view = full({ groups: list(full({ id: text, title: text, about: text })), settings: list(setting),
  keeps: { ...flag, description: "Whether AMC keeps changes for this person. Without an account the browser can keep them." }, problem: { type: ["string", "null"] },
  before: { type: ["object", "null"], additionalProperties: value, description: "What the last change replaced. Send it as values to take that change back. Null: there is nothing to take back." },
  sets: list(object({ id: text, title: text, about: text, values: { type: "object", additionalProperties: value, description: "The settings it changes. Null: what AMC came with. Send the wanted ones as values." },
    mine: { const: true, description: "The person kept it." } }, ["id", "title", "about", "values"])) });
const write = { sessionOnly: true, nativeIntent: true, data: view, responses: {
  "400": { description: "A value does not fit its setting. The error says what it can be. Nothing changed." },
  "403": { description: "Nobody with an account is signed in, or the organisation set this value." },
  "404": { description: "AMC has no setting with this name." },
  "409": { description: "AMC cannot use the file with the settings. The error says why." },
  "503": { description: "Another window is saving the settings. Try again." }
} };

const oneName = { ...full({ name: { ...text, minLength: 1, maxLength: 40 } }), additionalProperties: false };

const digest = { ...text, pattern: "^[a-f0-9]{64}$" };
const keptView = full({
  settings: list(object({ ...words, id: text, from: { ...text, enum: ["default", "workspace"] }, file: { ...text, description: "The signed file it stands in." },
    at: { ...text, description: "Where it stands in that file." } }, [...always, "file", "at"])),
  start: { type: ["object", "null"], description: "The set Usual here: what an owner suggests to everybody who works here. Send the wanted values to PATCH /settings. Null: nothing is suggested.",
    properties: { id: text, title: text, about: text, values: { type: "object", additionalProperties: value } } },
  files: list(full({ file: text, seen: { type: ["string", "null"], description: "Send it back with a change. Null while nothing in this file can be changed." },
    problem: { type: ["string", "null"], description: "Why nothing in this file can be changed." } }))
});

/** The settings that count for everybody in the workspace. */
export function keptSettingsOperations(): Paths {
  return protectedEndpoints("Workspace policy", [
    { method: "GET", path: "/policy/settings", summary: "Read the settings of the workspace", data: keptView,
      description: "Every setting that stands in a signed file of the workspace and that one owner may change alone." },
    { method: "POST", path: "/policy/settings", summary: "Change and sign settings of the workspace", sessionOnly: true, nativeIntent: true, data: keptView,
      description: "values names settings of one file. null puts one back to what AMC came with. seen is the digest of the file that the owner looked at. A signed note in the evidence says who changed what.",
      body: { ...object({ values: { type: "object", minProperties: 1, additionalProperties: value }, seen: digest,
        confirmed: { const: true, description: "The owner has read what makes AMC less strict." } }, ["values", "seen"]), additionalProperties: false },
      responses: {
        "400": { description: "VALUE_REFUSED: a value does not fit its setting. The error says what it can be. Nothing changed." },
        "403": { description: "Only an owner who signed in may change these settings." },
        "404": { description: "SETTING_UNKNOWN: the workspace has no setting with this name." },
        "409": { description: "Nothing changed. WEAKER_NEEDS_YES: the error says what gets weaker; send confirmed to do it. SETTINGS_CHANGED: read them again. Other codes come with their reason." },
        "423": { description: "VAULT_LOCKED: AMC cannot sign now. Unlock its key store, then try again." }
      } }
  ]);
}

export function settingsOperations(): Paths {
  return protectedEndpoints("Settings", [
    { method: "GET", path: "/settings", summary: "Read the signed-in person's settings", data: view,
      description: "Every personal setting with its words, its value and where the value comes from. Without an account the answer holds the defaults." },
    { method: "GET", path: "/settings/chat", summary: "Read what a new chat with one AI can choose", data: object({ settings: list(chatSetting), fast: { ...object({ times: { type: "number", description: "How many times the usual price." }, why: { ...text, description: "Why it cannot be chosen here." } }, ["times"]), description: "The faster way of this AI. Send fast: true when you start the chat. Missing for an AI that has none." } }, ["settings"]),
      query: { provider: text, model: text, tools: { ...text, enum: ["none", "workspace", "web"] }, agentId: text, effort: { ...text, description: "The level of thinking chosen for this chat. Some values count only without thinking." }, private: { ...text, enum: ["true"], description: "The chat is a private one. Some choices are not there for it." } }, requiredQuery: ["provider", "tools"],
      description: "Every chat setting with the values this AI takes, and the value that a new chat starts with. Send another one in settings when you start the chat." },
    { method: "GET", path: "/settings/commit-name", summary: "Read the person's name from their own Git settings", data: full({ name: { ...text, description: "As in Your Name <you@example.com>." } }),
      description: "Reads user.name and user.email once and keeps nothing. Only for a person at the computer where AMC runs." },
    { method: "POST", path: "/settings/commit-name", ...write, summary: "Take the person's name for commits from their own Git settings",
      description: "Reads user.name and user.email once from the Git settings of the person who runs this computer, and keeps them as the setting code.chat-name. With name it keeps them only when Git still says exactly this. Only for a person at the computer where AMC runs.",
      body: { ...object({ name: text }), additionalProperties: false } },
    { method: "GET", path: "/settings/month", summary: "Read what the signed-in person's chats cost this month",
      data: full({ month: { type: ["object", "null"], required: ["since", "usd", "estimated", "uncounted"], additionalProperties: false, properties: { since: { type: "integer" }, usd: { type: "number" }, estimated: { type: "integer" }, uncounted: { type: "integer" } } } }),
      description: "In dollars, since the first day of the month by the calendar of the computer that runs AMC, for the chats of this workspace. estimated: stopped or failed requests, which are in the sum by an estimate. uncounted: requests without a known price. month is null without an account, and when AMC cannot check a record." },
    { method: "PATCH", path: "/settings", ...write, summary: "Change some of the signed-in person's settings",
      description: "values names the settings to change. null puts one back to its default. Either all of them change or none.",
      body: { ...full({ values: { type: "object", minProperties: 1, additionalProperties: value } }), additionalProperties: false } },
    { method: "DELETE", path: "/settings", ...write, summary: "Put all settings of the signed-in person back",
      body: { ...full({ confirmed: { const: true } }), additionalProperties: false } },
    { method: "GET", path: "/settings/file", summary: "Read the signed-in person's settings as a file to take along", data: full({ text }),
      query: { aboutMe: { const: "yes", description: "Also the lines of About you, the name for commits and the words that an AI does not see." } }, description: "Only what the person changed. It holds no key and no rule of the workspace. Without aboutMe the name for commits and the words that an AI does not see stay out." },
    { method: "POST", path: "/settings/file", summary: "Read a file with settings without changing anything", sessionOnly: true, nativeIntent: true,
      description: "The answer says what fits this AMC and what stays behind. Send the wanted values with PATCH /settings, and the wanted lines with POST /about-you/lines.",
      data: full({ title: text, values: { type: "object", additionalProperties: value }, lines: list(full({ kind: text, text })), left: list(full({ what: text, why: text })) }),
      body: { ...full({ text: { ...text, description: "The words of the file." } }), additionalProperties: false },
      responses: { "400": { description: "FILE_REFUSED: AMC does not know this file. The error says what to choose." } } },
    { method: "POST", path: "/settings/sets", ...write, summary: "Keep the signed-in person's settings as a set", description: "The same name again replaces that set.", body: oneName },
    { method: "DELETE", path: "/settings/sets", ...write, summary: "Remove a set that the signed-in person kept", body: oneName }
  ]);
}
