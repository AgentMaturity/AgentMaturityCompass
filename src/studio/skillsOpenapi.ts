/** /api/v1/skills in Studio's API description. src/api/skillsRouter.ts answers it and docs/NATIVE_SKILLS.md explains it. */
import { flag, full, integer, list, object, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const orNull = (description: string) => ({ type: ["string", "null"], description });

const version = { ...text, pattern: "^[a-f0-9]{64}$", description: "The digest of the version that the person read, with all its files." };
const password = { ...text, format: "password", minLength: 1, maxLength: 1_024, description: "The owner's own password, checked again. It is never written down." };
const found = { ...text, description: "What the scan found, by line. Empty when it found nothing." };

const card = full({
  name: text, about: { ...text, description: "The skill's own description, on one line." }, from: { ...text, description: "Where it came from, in words." },
  state: { ...text, enum: ["ready", "waiting", "changed", "refused"] }, why: { ...text, description: "Why it is in this state, and what a person can do." },
  start: orNull("What a person types to start it. Null when it is not ready, or when only the AI can start it."), files: integer,
  digest: orNull("Of exactly this version, with all its files. Null when AMC cannot read it whole; then nobody can decide about it."),
  acceptedBy: orNull("Who accepted exactly this version."), acceptedUser: orNull("The id of that person's account, for a decision on the page."), acceptedAt: orNull("When it was accepted.")
});
const limits = full({
  closedTools: { ...stringList, description: "Tools that close for the rest of the chat when it starts, with everything that would lead around them." },
  onlyAfterFiles: { ...stringList, description: "The AI may start it by itself only after it opened a file whose path matches one of these." },
  onlyWhenYouAsk: { ...flag, description: "The AI may not start it by itself." }, notInTheMenu: { ...flag, description: "A person cannot start it with its name." }
});
const file = full({ path: text, bytes: integer, kind: { ...text, enum: ["text", "binary", "oversize"] }, found, text: orNull("Null when AMC does not show it: not text, too long, or a file that usually holds keys.") });
const address = object({ address: text, new: { ...flag, enum: [true], description: "The version accepted last did not name it." } }, ["address"]);
const addresses = { ...full({ web: list(address), mail: list(address), more: { ...integer, description: "How many more it names than the twenty of each that are listed." },
  before: { ...text, enum: ["none", "known", "unknown"], description: "Whether AMC could compare with another version that was accepted before: there is none, it could, or it does not know what that one named." },
  leftOut: { ...stringList, description: "Files AMC did not look into for this." } }), nullable: true, description: "The addresses AMC sees in the texts. A hint and not a check: an empty list does not say that the skill reaches nobody." };
const paper = full({ skill: card, place: { ...text, description: "Its folder or file on this computer." },
  text: orNull("Its instructions, exactly as they stand in the file."), found, limits, addresses, files: list(file) });

const unknown = { "404": { description: "AMC has no skill with this name." } };
const changed = "The skill changed while the person was reading it.";
const refused = {
  "400": { description: "AMC did not understand the request, or the skill cannot be read. The error says why." },
  "403": { description: "Not an owner with an account, a wrong password, a connection on which others could read the password, or records that do not verify." },
  "429": { description: "Too many wrong passwords. Retry-After says how many seconds to wait." }
};
const write = { sessionOnly: true, nativeIntent: true, data: card };

export function skillsOperations(): Paths {
  return protectedEndpoints("Skills", [
    { method: "GET", path: "/skills", sessionOnly: true, summary: "Read which skills work, which wait and why", data: full({ skills: list(card), notes: { ...stringList, description: "What kept AMC from reading a whole folder." } }),
      description: "Only a workspace owner on this computer can read the list. When a skill and its imported copy both await review, the copy has one card. An original that already works stays visible while the copy waits." },
    { method: "POST", path: "/skills", ...write, status: 201, summary: "Keep a way of working from a chat as a skill",
      description: "Give a one-line description and nonblank steps. Keeping them also accepts the skill. A text that holds what looks like a key, or that the scan flags, is not saved.",
      body: only({ name: { ...text, pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$" }, about: { ...text, description: "One line that says what it is for." }, text, password }),
      responses: { ...refused, "409": { description: "The name is taken, the text holds a key or was flagged, or AMC cannot read its records." } } },
    { method: "GET", path: "/skills/{name}", sessionOnly: true, query: { digest: version }, summary: "Read one skill whole before a decision", data: paper,
      responses: { ...unknown, "400": refused["400"], "409": { description: changed } } },
    { method: "POST", path: "/skills/{name}/decision", ...write, summary: "Accept a skill, or remove it",
      description: "Removing moves a skill out of AMC's home into a folder of removed skills. Nothing is deleted, and accepting it again brings it back.",
      body: only({ decision: { ...text, enum: ["accept", "remove"] }, digest: version, password }),
      responses: { ...refused, ...unknown, "409": { description: `${changed} Or its place is taken, or AMC cannot read its records.` } } }
  ]);
}
