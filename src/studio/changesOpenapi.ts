/** /api/v1/changes in Studio's API description. src/api/changesRouter.ts answers it and docs/AGENT_LOOP_CONTINUITY.md explains it. */
import { flag, full, integer, list, only, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

const orNull = (type: string, description: string) => ({ type: [type, "null"], description });
const chat = { ...text, pattern: "^[a-f0-9]{64}$", description: "The number of the chat." };
const hasChecks = { ...flag, description: "This folder has signed checks, and an owner can start them here." };
const folderCopy = orNull("string", "The copy of the folder that the chat works in. The paths then count from the top of the copy.");
const kind = { ...text, enum: ["new", "changed", "removed"] };
const lines = {
  path: text, kind,
  added: orNull("integer", "How many lines came. Null when AMC does not know it."), removed: orNull("integer", "How many lines went."),
  text: orNull("string", "The changed lines as a unified diff without its two file lines. Keys are hidden. Null when there are none to show."),
  cut: { ...flag, description: "More lines changed than text holds." }, edits: { ...flag, description: "text holds the single changes one after the other." },
  why: orNull("string", "Why there are no lines."), answers: { ...list(integer), description: "The answers of the chat that changed the file." },
  yes: { ...list(full({ name: text, at: integer })), description: "Who said yes to these changes, by the signed decisions." }
};
const file = full(lines);
const chatFile = full({ ...lines, back: orNull("integer", "Since when the file holds again what it held before, because somebody put it back.") });
const facts = full({ answer: integer, at: orNull("integer", "When the answer was complete."), provider: orNull("string", "Whose AI wrote it."), model: orNull("string", "Which one."),
  checks: { type: ["string", "null"], enum: ["passed", "failed", null], description: "The result of the checks after the last change. Null when there is none." } });
const checks = full({ checks: list(full({ id: text, title: text, command: text, stage: { ...integer, description: "When a check fails, the ones of a later stage are left out." }, seconds: { ...integer, description: "After this time AMC stops it." } })),
  rules: { ...text, description: "Stands for the signed rules. The next request names it." }, problem: orNull("string", "Why none of them can start here."),
  found: { ...list({ ...full({ id: text, command: text, script: orNull("string", "What the project puts behind this name now."), from: text, note: { ...text, description: "What to know before the yes. Only at a check that can change files." } }), required: ["id", "command", "script", "from"] }), description: "What AMC finds in the project while no check is set." }, mark: { ...text, description: "Stands for what was found." } });
const refused = {
  "400": { description: "AMC did not understand the address." },
  "403": { description: "Not the person of the chat, not at this computer, or a program." },
  "404": { description: "AMC could not find this chat, or it has no such answer." }
};

export function changesOperations(): Paths {
  return protectedEndpoints("Changes", [
    { method: "GET", path: "/changes", sessionOnly: true, summary: "Read what a chat changed in the files",
      description: "The list comes from the signed record of the chat and holds the changes of AMC's own file tools. otherSteps counts steps that may have changed something else.",
      query: { chat, answer: { ...integer, minimum: 1, description: "One answer, by its number in the chat." }, agentId: text }, requiredQuery: ["chat"],
      data: full({ answer: orNull("integer", "Null for the whole chat."), files: list(chatFile), otherSteps: integer, facts: list(facts), working: { ...flag, description: "The AI still works." }, git: { ...flag, description: "This folder is a Git folder." }, hasChecks, head: orNull("string", "The newest row of the record behind this list."), copyOf: orNull("string", "The chat that this one was copied from. Its changes stand in its own list."), folderCopy, copyGone: { ...flag, description: "Somebody took that copy of the folder away." },
        back: { ...full({ session: text, toTurn: integer }), type: ["object", "null"], description: "For amc session rewind: the chat in the record, and the last turn that stays." } }),
      responses: { ...refused, "409": { description: "AMC could not check the record of the chat, or it grew meanwhile." } } },
    { method: "GET", path: "/changes/git", sessionOnly: true, summary: "Read all open changes of the Git folder",
      description: "Also those that a command or a person made. Git runs inside the fence of AMC, without hooks.",
      query: { chat, agentId: text }, requiredQuery: ["chat"], data: full({ files: list(file), more: { ...flag, description: "There are more files than the list holds." }, hasChecks, folderCopy }),
      responses: { ...refused, "409": { description: "The chat has no folder, the folder is no Git folder, or this computer has no fence." } } },
    { method: "GET", path: "/changes/put-back", sessionOnly: true, summary: "Read what putting the files of an answer back would do",
      description: "Only for an owner who signed in at this computer. It changes nothing.",
      query: { chat, answer: { ...integer, minimum: 1, description: "Back to before this answer. Without it, before the first one." }, onward: { ...text, enum: ["1"], description: "Also the files that only later answers changed." }, agentId: text }, requiredQuery: ["chat"],
      data: full({ files: list(full({ path: text, what: { ...text, enum: ["back", "again", "gone", "already"] }, later: { ...list(integer), description: "Later answers that changed the file too." } })),
        stays: list(full({ path: text, why: text })), otherSteps: integer, head: { ...text, description: "The newest row of the record. The next request names it." } }),
      responses: { ...refused, "409": { description: "A chat of this folder is open or works, or nothing can go back." } } },
    { method: "POST", path: "/changes/put-back", sessionOnly: true, summary: "Put chosen files back to before an answer",
      description: "Only for an owner who signed in at this computer, with the password. AMC signs a row before the first file and one after the last.",
      nativeIntent: true, body: { ...only({ chat, answer: { ...integer, minimum: 1 }, onward: { ...flag, enum: [true], description: "As in the list." }, agentId: text, files: { ...list(text), minItems: 1, maxItems: 300 }, head: text, password: { ...text, writeOnly: true } }), required: ["chat", "files", "head", "password"] },
      data: full({ files: list(full({ path: text, done: flag })), record: { ...text, description: "The signed row with the result." } }),
      responses: { ...refused, "409": { description: "Something changed since the list was read, or a chat works. No file was changed." }, "429": { description: "Too many wrong passwords." } } },
    { method: "GET", path: "/changes/files", sessionOnly: true, summary: "List the files of the folder in which a chat works",
      description: "One folder, or a search by name in all of them. No link is followed. Without hidden, files that start with a dot or that .gitignore names are counted in left.",
      query: { chat, agentId: text, in: { ...text, description: "The folder to list. Without it, the top." }, find: { ...text, description: "Words of the name, in place of in." }, hidden: { ...text, enum: ["1"] } }, requiredQuery: ["chat"],
      data: full({ in: text, entries: list(full({ path: text, name: text, kind: { ...text, enum: ["folder", "file", "other"] }, size: orNull("integer", "Bytes."), changed: { ...flag, description: "This chat changed it." } })), more: flag, left: integer, folderCopy }),
      responses: { ...refused, "409": { description: "The chat has no folder, or the place is not in it." } } },
    { method: "GET", path: "/changes/files/text", sessionOnly: true, summary: "Read a file of the folder in which a chat works",
      description: "Up to 256 KB of text, with keys hidden. A file that usually holds keys, one that the rules close to the AI and one without text come without it.",
      query: { chat, agentId: text, path: text }, requiredQuery: ["chat", "path"], data: full({ path: text, size: orNull("integer", "Bytes."), text: orNull("string", "Null when there is none to show."), why: orNull("string", "Why there is no text."), closed: { ...flag, description: "The AI may not read it either." } }),
      responses: { ...refused, "409": { description: "The chat has no folder, or the file is not in it." } } },
    { method: "POST", path: "/changes/open", sessionOnly: true, summary: "Open a file of the folder in the person's own editor",
      description: "Only for the person of the chat, at the computer where AMC runs. The setting code.editor names the program; without a choice the folder opens. AMC starts it with a list of arguments and without a shell.",
      nativeIntent: true, body: { ...only({ chat, agentId: text, path: { ...text, description: "From the folder of the workspace." }, line: { ...integer, minimum: 1 } }), required: ["chat", "path"] },
      data: full({ opensIn: text }), responses: { ...refused, "409": { description: "The file is not in the folder, the screen is at another computer, or AMC found no such program." } } },
    { method: "GET", path: "/changes/commit", sessionOnly: true, summary: "Read what a commit of the open changes would hold",
      description: "Only for an owner who signed in at this computer. It names the person as Git knows them here, and changes nothing.",
      query: { chat, agentId: text }, requiredQuery: ["chat"],
      data: full({ files: list(full({ path: text, kind, mark: { ...text, description: "Stands for this state of the file. The next request names it." }, closed: { ...flag, description: "Usually holds keys, so it cannot go into the commit." }, filtered: { ...flag, description: "A filter of Git changes it on the way into a commit, so only the person's own Git can commit it." }, mine: { ...flag, description: "This chat changed it." } })),
        more: flag, who: { ...full({ name: text, address: text }), type: ["object", "null"] }, hooks: { ...flag, description: "The project has checks that AMC does not start." },
        problem: { ...full({ words: text, commands: list(text), byHand: flag }), type: ["object", "null"], description: "What stands in the way." }, first: { ...text, description: "A first line for the message." }, end: { ...text, description: "What AMC puts at the end, by the settings of the person." } }),
      responses: { ...refused, "409": { description: "The chat has no folder or works, the folder is no Git folder, or this computer has no fence." } } },
    { method: "POST", path: "/changes/commit", sessionOnly: true, summary: "Make a Git commit of chosen files",
      description: "Only for an owner who signed in at this computer, with the password. AMC signs a row before Git starts and one with the result. Checks of the project are not started.",
      nativeIntent: true, body: { ...only({ chat, agentId: text, message: text, password: { ...text, writeOnly: true }, files: { ...list(full({ path: text, mark: text })), minItems: 1, maxItems: 300 } }), required: ["chat", "files", "message", "password"] },
      data: full({ commit: orNull("string", "The number that Git gave. Null when the commit is made and Git did not say which one it is."), files: integer, record: orNull("string", "The signed row with the result. Null when AMC could not write it.") }),
      responses: { ...refused, "409": { description: "A file changed since the list was read, or something stands in the way. No commit was made." }, "429": { description: "Too many wrong passwords." } } },
    { method: "GET", path: "/changes/pull-request", sessionOnly: true, summary: "Prepare title and text of a pull request",
      description: "Only for an owner who signed in at this computer. AMC reads the Git folder, sends nothing and calls nobody. A name or a password in the address of the server is never part of the answer.",
      query: { chat, agentId: text }, requiredQuery: ["chat"],
      data: full({ title: text, text, branch: orNull("string", "Null when the folder stands on no branch."), place: { ...full({ host: text, owner: text, repository: text }), type: ["object", "null"], description: "Where the branch goes." },
        url: orNull("string", "The page of GitHub or GitLab for a new pull request."), push: orNull("string", "The command that sends the branch. The person types it."), problem: { ...full({ words: text, command: orNull("string", "What helps.") }), type: ["object", "null"] },
        send: { ...full({ commit: { ...text, description: "The newest commit of the branch. The yes counts for this one." }, commits: { ...integer, description: "How many commits go out, as far as this computer knows." }, there: { ...flag, description: "The local record for the remote branch points at this commit." }, checks: { ...flag, description: "The project has a check before a branch goes out, and AMC does not start it." }, problem: orNull("string", "Why AMC does not send this branch. The command in push stays.") }), type: ["object", "null"], description: "Null while AMC does not know the server." } }),
      responses: { ...refused, "409": { description: "This folder is no Git folder, has no commit, or this computer has no fence." } } },
    { method: "POST", path: "/changes/pull-request", sessionOnly: true, summary: "Send the branch of this folder once",
      description: "Only for an owner who signed in at this computer, with the password. The person's own Git sends the branch to GitHub or GitLab. Nothing is forced, and no hook runs. AMC signs a row before it and one with the result. No tool of an AI reaches it.",
      nativeIntent: true, body: { ...only({ chat, agentId: text, host: { ...text, enum: ["github.com", "gitlab.com"] }, owner: text, repository: text, branch: text, commit: { ...text, description: "What the person read. When anything of it changed, nothing is sent." }, password: { ...text, writeOnly: true } }), required: ["chat", "host", "owner", "repository", "branch", "commit", "password"] },
      data: full({ commit: text, there: { ...flag, description: "The server held it already." }, record: orNull("string", "The signed row with the result. Null when AMC could not write it.") }),
      responses: { ...refused, "409": { description: "The branch or the way to the server changed, the way is not the usual one, or the server did not take the branch." }, "429": { description: "Too many wrong passwords." } } },
    { method: "GET", path: "/changes/checks", sessionOnly: true, summary: "List the checks of this folder",
      description: "Only for an owner who signed in at this computer. The commands come from the signed rules. While no check is set, `found` names what AMC finds in the files of the project.",
      query: { chat, agentId: text }, requiredQuery: ["chat"], data: checks, responses: { ...refused, "409": { description: "This chat does not work in the folder." } } },
    { method: "POST", path: "/changes/checks", sessionOnly: true, summary: "Run one check of this folder",
      description: "Only for an owner who signed in at this computer. AMC runs one signed command inside its fence, without a network, and signs a row before it and one with the result. Closing the request stops the check.",
      nativeIntent: true, body: { ...only({ chat, agentId: text, check: text, rules: { ...text, description: "The signed rules that were read with the list." } }), required: ["chat", "check", "rules"] },
      data: full({ id: text, result: { ...text, enum: ["passed", "failed", "slow", "stopped", "not-run"] }, exitCode: orNull("integer", "What the command answered."), text: { ...text, description: "The end of what it printed, without keys." }, cut: flag, fix: orNull("string", "How to repair it, by the signed rules."), record: orNull("string", "The signed row with the result. Null when AMC could not write it.") }),
      responses: { ...refused, "409": { description: "The checks changed, the AI works, or this folder or this computer cannot run them. Nothing was started." } } },
    { method: "POST", path: "/changes/checks/add", sessionOnly: true, summary: "Put found checks into the signed rules",
      description: "Only for an owner who signed in at this computer, with the password. AMC also runs them after an answer that changed files.",
      nativeIntent: true, body: { ...only({ chat, agentId: text, ids: { ...list(text), minItems: 1, maxItems: 8 }, mark: text, password: { ...text, writeOnly: true } }), required: ["chat", "ids", "mark", "password"] },
      data: checks, responses: { ...refused, "409": { description: "The project or the rules changed meanwhile. Nothing was saved." }, "429": { description: "Too many wrong passwords." } } }
  ]);
}
