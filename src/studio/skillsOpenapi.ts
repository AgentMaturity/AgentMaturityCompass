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
  acceptedBy: orNull("Who accepted exactly this version."), acceptedUser: orNull("The id of that person's account, for a decision on the page."), acceptedAt: orNull("When it was accepted."),
  onlyWhenAsked: orNull("What keeps an AI from starting it by itself: `file` (its own file), `all` (the switch for all skills) or `skill` (the one for this skill). Null when an AI may start it."),
  fitsTheList: { ...flag, description: "It waits, AMC read it whole and found nothing, so an owner may accept it from the list." }, fromList: { ...flag, description: "This version was accepted from the list, without its text being opened." }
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

const byItself = full({ tool: { ...text, enum: ["listed", "missing", "unverified"], description: "Whether the signed list of tools holds the tool with which an AI starts a skill, or whether AMC cannot rely on that list." },
  onlyWhenAsked: { ...flag, description: "An AI starts a skill only when a person types its name." }, told: { ...integer, description: "How many skills an AI is told about at the start of a chat." },
  leftOut: { ...stringList, description: "Ready skills it is not told about, for want of room." } });
const listed = { skills: list(card), byItself, notes: { ...stringList, description: "What kept AMC from reading a whole folder." }, counts: { ...text, description: "When a change of them counts." } };
const skillList = full(listed);
const mayStart = { ...flag, description: "True lets an AI start it by itself, and needs the password. False closes that and needs none." };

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
    { method: "GET", path: "/skills", sessionOnly: true, summary: "Read which skills work, which wait and why", data: skillList,
      description: "Only a workspace owner on this computer can read the list. When a skill and its imported copy both await review, the copy has one card. An original that already works stays visible while the copy waits." },
    { method: "POST", path: "/skills", ...write, status: 201, summary: "Keep a way of working from a chat as a skill",
      description: "Give a one-line description and nonblank steps. Keeping them also accepts the skill. A text that holds what looks like a key, or that the scan flags, is not saved.",
      body: only({ name: { ...text, pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$" }, about: { ...text, description: "One line that says what it is for." }, text, password }),
      responses: { ...refused, "409": { description: "The name is taken, the text holds a key or was flagged, or AMC cannot read its records." } } },
    { method: "POST", path: "/skills/by-itself", ...write, data: skillList, summary: "Let AIs start skills by themselves, or only when a person types a name",
      description: "Counts for all skills on this computer. Opening also adds the tool `skill.load` to the signed list of tools of this workspace when it is missing there.",
      body: object({ byItself: mayStart, password }, ["byItself"]), responses: { ...refused, "409": { description: "The list of tools does not verify or changed, AMC runs without signing, or it cannot read its records." } } },
    { method: "POST", path: "/skills/decisions", ...write, summary: "Accept several skills from the list",
      description: "For skills that wait, that AMC read whole and in which it found nothing. Each one gets a signed row that says its text was not opened. One that changed meanwhile is left out, and the others stay accepted.",
      data: full({ ...listed, accepted: { ...stringList, description: "The names it accepted." }, left: list(full({ name: text, why: text })) }),
      body: object({ skills: { ...list(object({ name: text, digest: version })), minItems: 1, maxItems: 50 }, password }),
      responses: { ...refused, "409": { description: `${changed} Or one of them has to be opened and read first.` } } },
    { method: "GET", path: "/skills/{name}", sessionOnly: true, query: { digest: version }, summary: "Read one skill whole before a decision", data: paper,
      responses: { ...unknown, "400": refused["400"], "409": { description: changed } } },
    { method: "POST", path: "/skills/{name}/decision", ...write, summary: "Accept a skill, or remove it",
      description: "Removing moves a skill out of AMC's home into a folder of removed skills. Nothing is deleted, and accepting it again brings it back.",
      body: only({ decision: { ...text, enum: ["accept", "remove"] }, digest: version, password }),
      responses: { ...refused, ...unknown, "409": { description: `${changed} Or its place is taken, or AMC cannot read its records.` } } },
    { method: "POST", path: "/skills/{name}/by-itself", ...write, summary: "The same for one skill",
      body: object({ byItself: mayStart, digest: version, password }, ["byItself", "digest"]),
      responses: { ...refused, ...unknown, "409": { description: `${changed} Or its own file closes it, or the switch for all skills does.` } } }
  ]);
}
