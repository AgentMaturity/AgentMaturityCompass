/** /api/v1/copies in Studio's API description. src/api/copiesRouter.ts answers it and docs/WORK_IN_A_FOLDER.md explains it. */
import { flag, full, integer, list, only, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

const chat = { ...text, pattern: "^[a-f0-9]{64}$", description: "The number of the chat." };
const password = { ...text, writeOnly: true }, record = { ...text, description: "The signed row with the result." };
const name = { ...text, pattern: "^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$" }, branch = { ...text, description: "The branch of the copy in Git." };
const refused = {
  "400": { description: "AMC did not understand the request." },
  "403": { description: "Not at this computer, a program, or an account that may not do this." },
  "404": { description: "AMC could not find this chat." }
};
const wrong = { "429": { description: "Too many wrong passwords." } };

export function copiesOperations(): Paths {
  return protectedEndpoints("Copies of the folder", [
    { method: "GET", path: "/copies", sessionOnly: true, summary: "List the copies of this folder",
      description: "A chat can work in a copy of the folder, so that two chats do not change the same files.",
      query: { agentId: text }, data: full({ why: { type: ["string", "null"], description: "Why AMC cannot copy this folder. Null when it can." }, copies: list(full({ name, branch })) }), responses: refused },
    { method: "POST", path: "/copies", sessionOnly: true, summary: "Make a copy of this folder",
      description: "A linked copy of Git on a branch of its own, from the last commit. Open changes of the folder stay in the folder. A chat that names the copy in `folderCopy` works there.",
      nativeIntent: true, body: { ...only({ agentId: text, name }), required: [] }, data: full({ name, branch }),
      responses: { ...refused, "409": { description: "This folder is no Git folder, has no commit, its rules do not allow it, or the name is taken. No copy was made." } } },
    { method: "GET", path: "/copies/work", sessionOnly: true, summary: "Read what is new in the copy of a chat",
      description: "Only for an owner who signed in at this computer. It changes nothing.",
      query: { chat, agentId: text }, requiredQuery: ["chat"],
      data: full({ name, branch, files: { ...list(full({ path: text, kind: { ...text, enum: ["new", "changed", "removed"] } })), description: "What the folder would get." },
        stays: { ...list(text), description: "Files that usually hold keys. They stay in the copy." }, more: { ...flag, description: "There are more files than the list holds." },
        removeMark: { ...text, description: "Needed for removal when the copy has uncommitted work." }, mark: { ...text, description: "Stands for this state of the copy. The next request names it." }, open: { ...list(text), description: "What no commit holds, and nobody took over yet." }, leftOut: { ...list(text), description: "What no commit takes: Git leaves it out, or it usually holds keys." },
        taken: { ...list(text), description: "What no commit holds, but the folder got: a person took it over, or the folder holds the same words." }, since: { ...list(text), description: "Of these, what the folder holds with other words by now, or no more." } }),
      responses: { ...refused, "409": { description: "The chat works in the folder itself, the AI still works, or the copy is gone." } } },
    { method: "POST", path: "/copies/take-over", sessionOnly: true, summary: "Take the work of a copy over into the folder",
      description: "Only for an owner who signed in at this computer, with the password. AMC signs a row before Git starts and one with the result. When the folder changed in the same places, nothing changes.",
      nativeIntent: true, body: { ...only({ chat, agentId: text, mark: { ...text, description: "The mark from GET /copies/work: the state of the copy that the person looked at." }, leave: { ...list(text), maxItems: 64_000, description: "Files of the list that stay in the copy. The next list has them again." }, password }), required: ["chat", "mark", "password"] }, data: full({ files: integer, record }),
      responses: { ...refused, ...wrong, "409": { description: "The folder or the copy changed, or something stands in the way. Nothing was taken over." } } },
    { method: "POST", path: "/copies/remove", sessionOnly: true, summary: "Remove a copy of the folder",
      description: "Only for an owner who signed in at this computer, with the password. A copy with work that no commit holds, and that nobody took over, stays. The branch always stays.",
      nativeIntent: true, body: { ...only({ chat, agentId: text, removeMark: text, password }), required: ["chat", "password"] }, data: full({ branch, record }),
      responses: { ...refused, ...wrong, "409": { description: "Something stands only in the copy, or the AI still works. The copy is still there." } } }
  ]);
}
