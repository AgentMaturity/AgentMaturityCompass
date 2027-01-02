/** /api/v1/folders in Studio's API description. src/api/foldersRouter.ts answers it and docs/WORKSPACE_TRUST.md explains it. */
import { flag, full, integer, list, only, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

const orNull = (description: string) => ({ type: ["string", "null"], description });
const password = { ...text, format: "password", minLength: 1, maxLength: 1_024, writeOnly: true, description: "The owner's own password, checked again. It is never written down." };
const digest = { ...text, pattern: "^[a-f0-9]{64}$", description: "Of what the folder brings. The yes names it." };
const item = only({ kind: { ...text, enum: ["instructions", "skill", "command", "hooks", "keys", "address", "helper", "server"] }, name: text, count: { ...integer, description: "How many programs a hooks file starts." } });
const card = {
  state: { ...text, enum: ["ask", "changed", "trusted", "unreadable"] }, asks: { ...flag, description: "There is something to decide." },
  blocks: { ...flag, description: "No chat starts here before the yes, because the folder's own signed rules would count." },
  items: { ...list({ ...item, required: ["kind", "name"] }), description: "The instruction files, skills, programs, keys and tool programs of the folder. Names only." },
  complete: { ...flag, description: "False when AMC could not list everything." }, digest, words: orNull("What a person can do when AMC cannot tell.")
};
const folders = list(full({ id: { ...text, pattern: "^[a-f0-9]{16}$" }, path: text, since: orNull("When a person trusted it. Null when it counts because AMC was set up in it."), here: flag,
  state: { ...text, enum: ["running", "stopped", "gone"], description: "Whether its own AMC runs. gone: the folder is not there any more, or belongs to another account of this computer." },
  address: orNull("Where its own AMC answers, after it showed that it holds the keys of this folder. Null for this folder."), command: orNull("What a person types to start AMC there.") }));
const key = { state: { ...text, enum: ["confirmed", "open", "refused"], description: "open: nobody confirmed the key on this computer yet. refused: this computer does not accept it." }, fingerprint: orNull("Of the key that signs the records of this folder."), words: orNull("What a person can do when the page cannot.") };
const listed = full({ here: full({ ...card, path: text }), folders, starts: { ...flag, description: "The page may start AMC in a folder of the list. Not in the Mac app." } });
const refused = { "400": { description: "AMC did not understand the request." }, "403": { description: "Not an owner, not at this computer, a program, or a wrong password. Nothing was changed." } };
const decided = { ...refused, "409": { description: "It changed since it was read, or AMC cannot read its list. Nothing was changed." }, "429": { description: "Too many wrong passwords." } };

export function foldersOperations(): Paths {
  return protectedEndpoints("Folders", [
    { method: "GET", path: "/folders/here", sessionOnly: true, summary: "Read what the open folder brings along", description: "For everybody who may chat at this computer. It changes nothing.", data: full(card), responses: refused },
    { method: "GET", path: "/folders", sessionOnly: true, summary: "List the folders that this computer trusts", description: "Only for an owner who signed in at this computer.", data: listed, responses: refused },
    { method: "POST", path: "/folders/trust", sessionOnly: true, summary: "Trust the open folder", description: "Only for an owner who signed in at this computer, with the password. New answers then use the folder's own instructions, and new chats its own skills and commands. Its programs, and skills from other programs, still need a review of their own. AMC signs a row first.",
      nativeIntent: true, body: { ...only({ digest, password }), required: ["digest", "password"] }, data: full(card), responses: decided },
    { method: "POST", path: "/folders/end", sessionOnly: true, summary: "Stop trusting a folder", description: "Only for an owner who signed in at this computer, with the password. No file changes. AMC signs a row first.",
      nativeIntent: true, body: { ...only({ id: { ...text, pattern: "^[a-f0-9]{16}$" }, password }), required: ["id", "password"] }, data: listed, responses: decided },
    { method: "POST", path: "/folders/start", sessionOnly: true, summary: "Start AMC in another folder", description: "Only for an owner who signed in at this computer, with the password, and only for a folder of the list whose AMC does not run. It opens the vault there with the password that this computer remembers, or it does not start. AMC signs a row in this folder first.",
      nativeIntent: true, body: { ...only({ id: { ...text, pattern: "^[a-f0-9]{16}$" }, password }), required: ["id", "password"] }, data: listed, responses: decided },
    { method: "GET", path: "/folders/key", sessionOnly: true, summary: "Read the key that signs the records of the open folder", description: "Only for an owner who signed in at this computer.", data: full(key), responses: refused },
    { method: "POST", path: "/folders/key", sessionOnly: true, summary: "Confirm the key of the open folder", description: "Only for an owner who signed in at this computer, with the password. AMC checks the records with this key first. This computer then accepts it for a year. AMC signs a row first.",
      nativeIntent: true, body: { ...only({ fingerprint: digest, password }), required: ["fingerprint", "password"] }, data: full({ ...key, renewWith: orNull("The file that renews it in a year, when AMC made it now.") }), responses: decided }
  ]);
}
