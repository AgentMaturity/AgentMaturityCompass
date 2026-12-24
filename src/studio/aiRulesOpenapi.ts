/** What an AI may do in this folder (api/aiRulesRouter.ts), for the API reference. */
import { flag, list, full, object, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const digest = { ...text, pattern: "^[a-f0-9]{64}$" };
const names = { ...stringList, minItems: 1, maxItems: 16 };
const action = { type: "object", nullable: true, description: "What the button does: names and on for a switch, commands and label for the form about commands, page and label for a way to another page, or null.", additionalProperties: true };
const ownYes = full({ on: flag, refusal: { ...text, nullable: true }, ask: flag });
const view = full({ problem: { ...text, nullable: true, description: "Why nothing can be changed here now." }, digest: { ...digest, nullable: true }, privateChats: flag,
  rows: list(full({ id: text, title: text, on: flag, sentence: text, action })),
  commands: { ...full({ state: { ...text, enum: ["off", "folder", "on"] }, refusal: { ...text, nullable: true }, about: stringList,
    rules: { ...full({ never: list(full({ entry: text, words: text })), byHand: stringList, always: stringList, skip: stringList, asks: { ...text, nullable: true }, looking: stringList, starts: stringList, exact: stringList, notes: stringList }), nullable: true,
      description: "What never runs, what always asks, what runs without a question (skip) unless asks says why every command asks here, and the only commands that may run when a list is not empty." },
    ownYes }), nullable: true, description: "Commands, and whether the own yes of an owner is enough for one." },
  closed: { ...full({ usual: stringList, open: { type: "integer" }, own: stringList, byHand: stringList, differ: flag, commands: { ...text, enum: ["off", "cannot", "open", "closed"] }, notes: stringList }), nullable: true,
    description: "Files that stay closed by their name: AMC's usual names, how many of them are open here, and the names that an owner added. commands says whether a command can open them." },
  sites: { ...full({ pages: stringList, search: stringList, broad: stringList, ownYes }), nullable: true, description: "The web sites whose pages may be opened, the services that may be searched, and what programs may reach through ToolHub (broad), where a name also opens every name below it." },
  tools: list(full({ name: text, label: text, kind: text, on: flag, now: text, action, why: { ...text, nullable: true }, details: stringList })) });
const shown = { digest, words: stringList, weaker: { ...stringList, description: "Every point that makes AMC less strict. Send them back as confirmed." }, also: { ...stringList, description: "Questions and chats that end, and what to do afterwards." } };

const answer = { ...text, enum: ["never", "asks", "free", "open"] };

export function aiRulesOperations(): Paths {
  return protectedEndpoints("Workspace policy", [
    { method: "GET", path: "/policy/ai-rules", summary: "Read what an AI may do in this folder",
      description: "Six rows in plain words, and one line for each tool with its limits. Every signed-in person may read it.", data: view,
      responses: { "409": { description: "AMC could not read the rules. Run amc verify all to see what is wrong." } } },
    { method: "GET", path: "/policy/ai-rules/earlier", summary: "Read who changed what an AI may do, and when",
      description: "The newest 50 changes of the signed list, the newest first, and the list before them. why says why an owner cannot put a list back, or is null. For owners and auditors.",
      data: full({ lists: list(full({ digest, at: { type: "integer", nullable: true }, who: { ...text, nullable: true }, words: stringList, why: { ...text, nullable: true } })) }),
      responses: { "409": { description: "AMC could not read the signed rows. Run amc verify all to see what is wrong." } } },
    { method: "GET", path: "/policy/ai-rules/sentences", summary: "Read which sentences of AGENTS.md and CLAUDE.md could become rules",
      description: "Each sentence that forbids a command or asks for a question before it, with the rule it gives (ready), and the others with the reason why they give none (without). AMC reads them only in a trusted folder and changes nothing. For owners.",
      data: full({ refusal: { ...text, nullable: true }, ready: list(full({ id: text, file: text, line: { type: "integer" }, text, sha256: digest, list: { ...text, enum: ["never", "always"] }, commands: stringList })),
        later: { type: "integer", description: "How many more sentences give a rule. AMC shows 12 in one go." }, without: list(full({ file: text, line: { type: "integer" }, text, why: text })), more: { type: "integer" } }),
      responses: { "409": { description: "AMC could not read the files." } } },
    { method: "POST", path: "/policy/ai-rules/try", summary: "Ask whether something would run",
      description: "A command, a file of the folder, a web address or the name of a tool of a server, judged by the signed rules in the order of a real call. AMC starts nothing and keeps nothing, and the answer does not repeat the text. For every signed-in person.",
      body: { ...object({ text: { ...text, maxLength: 8192 }, agentId: { ...text, description: "The agent whose own rules count too. Without it, the agent of this folder." } }, ["text"]), additionalProperties: false },
      data: full({ kind: { ...text, enum: ["command", "file", "site", "tool"] }, rows: list(full({ what: text, is: { ...text, enum: ["yes", "asks", "never"] }, sentence: text })), roles: { ...stringList, description: "The roles of which somebody can say yes, when AMC asks." } }),
      responses: { "400": { description: "Check the required fields and their values." }, "409": { description: "The text is empty, longer than 8,192 letters, or an address with a password in it. The message says which." } } },
    { method: "POST", path: "/policy/ai-rules/bring", summary: "Read the rules of Claude Code or Codex",
      description: "The text of one settings.json of Claude Code, or of one .rules file of Codex. The answer says for each deny and ask rule what it becomes here, and why another one gives no rule. AMC runs nothing in the file and keeps nothing of it. For every signed-in person.",
      body: { ...object({ file: { ...text, maxLength: 1024, description: "The name of the file. Its ending says whose file it is." }, text }, ["file", "text"]), additionalProperties: false },
      data: full({ file: text, sha256: digest, rules: list(full({ id: text, list: { ...text, enum: ["never", "always", "closed"] }, text, from: text })), without: list(full({ from: text, why: text })),
        had: { type: "integer", description: "Rules that this folder has already." }, allowed: { type: "integer", description: "Rules there that let commands run without a question. AMC brings none of them." } }),
      responses: { "400": { description: "Check the required fields and their values." }, "409": { description: "The file is larger than 256 KB, or AMC cannot read it. The message says which." } } },
    { method: "POST", path: "/policy/ai-rules", summary: "Change what every AI in this folder may do",
      description: "Without approve the answer says what would change, and nothing is written. A signed-in owner sends the digest of that answer as approve, and every point of weaker as confirmed, to sign exactly those changes. A tool that comes back has its last limits. The change commands lets agents run commands in the fence, and ownYes says whether the own yes of an owner who works alone is enough for one, and ownYesWeb the same for web pages. The answer keep is signed at once. The change rule adds or removes a command that never runs, that always asks, that runs without a question in a chat of AMC (skip, one whole command), or one of the only commands that may run. The change looking lets the short list of commands that only look at the folder run without a question. The change closed closes one more name for every file tool or opens it again, closes the usual names, gives every file tool the same names, or says whether commands keep to them. The change site puts one web site on the list or takes it off, by its exact name: pages for sites that agents may open, search for a service that they may search with. The change sentences makes rules of the ticked sentences, by the id and the fingerprint of the file from the list of sentences. The change bring makes rules of the ticked ids from the answer of /policy/ai-rules/bring, for the same file and text. The change back puts an earlier list back by its fingerprint. With lastWeek and without approve, AMC also judges the steps of the last seven days under the list now and under the new one, at most 2,000 of them or five seconds, and the answer holds the numbers. The signed row then holds the numbers too. Requires the Studio origin and session proof.",
      sessionOnly: true, nativeIntent: true, body: { ...object({ change: { oneOf: [only({ names, on: flag }), { ...object({ commands: { ...flag, enum: [true] }, ownYes: flag, ownYesWeb: flag }, ["commands", "ownYes"]), additionalProperties: false }, { ...object({ ownYes: { ...text, enum: ["on", "two", "keep"] }, for: { ...text, enum: ["commands", "web"], description: "Without it, commands." } }, ["ownYes"]), additionalProperties: false },
          only({ rule: only({ list: { ...text, enum: ["never", "always", "skip", "starts", "exact"] }, text, on: flag }) }), only({ looking: { ...flag, enum: [true] } }),
          only({ closed: { oneOf: [only({ name: text, on: flag }), only({ all: { ...text, enum: ["usual", "same"] } }), only({ commands: flag })] } }), only({ site: only({ name: text, on: flag, for: { ...text, enum: ["pages", "search"] } }) }), only({ sentences: { ...list(only({ id: text, sha256: digest })), minItems: 1, maxItems: 12 } }), only({ bring: only({ file: text, text, rules: { ...stringList, minItems: 1, maxItems: 200 } }) }), only({ back: digest })] }, lastWeek: { ...flag, enum: [true], description: "Also look at the last seven days again." }, approve: digest, confirmed: stringList, password: { ...text, maxLength: 1024, description: "The password of the owner, only for a change that makes one yes enough. The answer without approve then says password." } }, ["change"]), additionalProperties: false },
      data: object({ signed: flag, password: flag, ...shown, lastWeek: { ...full({ calls: { type: "integer" }, refused: { type: "integer" }, free: { type: "integer" }, words: stringList, shown: list(full({ at: { type: "integer" }, tool: text, text, was: answer, would: answer })) }),
        description: "The steps of the last seven days that would have had another answer. shown holds up to 50 of them, only from chats of the owner who asks." } }, ["signed", "words", "weaker", "also"]),
      responses: { "403": { description: "Not an owner, or the password is missing or wrong. Nothing was signed." }, "429": { description: "Too many wrong passwords. Wait, then try again." }, "201": { description: "Signed. The data also holds eventId and listDigest, the fingerprint of the new list." },
        "400": { description: "Check the required fields and their values." },
        "409": { description: "Nothing was signed, or the change stopped half-way. The code is RULES_CHANGED, RULES_NOT_TRUSTED, PLAN_FIXES_LIST, CONFIRM_WEAKER, NOTHING_TO_CHANGE, NOT_POSSIBLE or CHANGE_STOPPED." },
        "423": { description: "The vault is locked. Unlock it, then try again." } } }
  ]);
}
