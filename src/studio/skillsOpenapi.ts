/** /api/v1/skills in Studio's API description. src/api/skillsRouter.ts answers it and docs/NATIVE_SKILLS.md explains it. */
import { flag, full, integer, list, object, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const orNull = (description: string) => ({ type: ["string", "null"], description });

const version = { ...text, pattern: "^[a-f0-9]{64}$", description: "The digest of the version that the person read, with all its files." };
const password = { ...text, format: "password", minLength: 1, maxLength: 1_024, description: "The owner's own password, checked again. It is never written down." };
const found = { ...text, description: "What the scan found, by line. Empty when it found nothing." };

const card = full({
  name: text, about: { ...text, description: "The skill's own description, on one line." }, from: { ...text, description: "Where it came from, in words." },
  state: { ...text, enum: ["ready", "waiting", "changed", "refused"] }, why: { ...text, description: "Why it is in this state, and what a person can do." },
  start: orNull("What a person types to start it. Null when it is not ready, or when only the AI can start it."), hint: orNull("What its file says about the words that belong after the name."), files: integer,
  digest: orNull("Of exactly this version, with all its files. Null when AMC cannot read it whole; then nobody can decide about it."),
  acceptedBy: orNull("Who accepted exactly this version."), acceptedUser: orNull("The id of that person's account, for a decision on the page."), acceptedAt: orNull("When it was accepted."),
  onlyWhenAsked: orNull("What keeps an AI from starting it by itself: `file` (its own file), `all` (the switch for all skills) or `skill` (the one for this skill). Null when an AI may start it."),
  fitsTheList: { ...flag, description: "It waits, AMC read it whole and found nothing, so an owner may accept it from the list." }, fromList: { ...flag, description: "This version was accepted from the list, perhaps without its text being opened." }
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
  text: orNull("Its instructions, exactly as they stand in the file."), found, limits, addresses, files: list(file),
  edit: { ...full({ own: { ...flag, description: "It stands in AMC's own folder, so its words can change there. If not, a person makes a copy." }, about: text, text, blanks: stringList, otherFiles: integer, numbered: flag }), nullable: true, description: "What its form starts from, once somebody accepted this version. Null when AMC cannot read it." },
  top: list(full({ name: text, value: text, does: { ...text, enum: ["follows", "shows", "not", "unknown"], description: "What AMC does with this line at the top of the file." } })),
  cameFrom: { ...full({ address: text, ref: text }), nullable: true, description: "Where a person took it from, when AMC can look there for a newer version." } });
const words = { about: { ...text, description: "One line that says what it is for." }, text, blanks: { ...stringList, maxItems: 20, description: "Names in the text, such as `customer` for `$customer`. AMC fills them with the words after the name, in this order." } };

const byItself = full({ tool: { ...text, enum: ["listed", "missing", "unverified"], description: "Whether the signed list of tools holds the tool with which an AI starts a skill, or whether AMC cannot rely on that list." },
  onlyWhenAsked: { ...flag, description: "An AI starts a skill only when a person types its name." }, told: { ...integer, description: "How many skills an AI is told about at the start of a chat." },
  leftOut: { ...stringList, description: "Ready skills it is not told about, for want of room." } });
const listed = { skills: list(card), byItself, notes: { ...stringList, description: "What kept AMC from reading a whole folder." }, counts: { ...text, description: "When a change of them counts." } };
const skillList = full(listed);
const mayStart = { ...flag, description: "True lets an AI start it by itself, and needs the password. False closes that and needs none." };

const from = { address: { ...text, description: "An https address of a repository, or a link to one version, branch or folder in it." }, version: { ...text, description: "A whole commit id, a branch or a tag. Empty for the version in the link, or for the newest one." },
  folder: { ...text, description: "Look only below this folder. Empty: the one in the link, or everything." } };
const took = full({ taken: list(full({ name: text, digest: version, notes: { ...stringList, description: "What to know before reading it." } })), left: list(full({ name: text, why: text })), counts: text });
const notTaken = { "409": { description: "The address or version cannot be read, it did not answer, it holds no skill, or AMC cannot take what it holds. The error says why." } };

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
      body: { ...object({ name: { ...text, pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$" }, ...words, password }, ["name", "about", "text", "password"]), additionalProperties: false },
      responses: { ...refused, "409": { description: "The name is taken, the text holds a key or was flagged, or AMC cannot read its records." } } },
    { method: "POST", path: "/skills/by-itself", ...write, data: skillList, summary: "Let AIs start skills by themselves, or only when a person types a name",
      description: "Counts for all skills on this computer. Opening also adds the tool `skill.load` to the signed list of tools of this workspace when it is missing there.",
      body: object({ byItself: mayStart, password }, ["byItself"]), responses: { ...refused, "409": { description: "The list of tools does not verify or changed, AMC runs without signing, or it cannot read its records." } } },
    { method: "POST", path: "/skills/decisions", ...write, summary: "Accept several skills from the list",
      description: "For skills that wait, that AMC read whole and in which it found nothing. One with a file that usually holds keys has to be opened by itself. Each one gets a signed row that says whether its text was shown before (`shown`). One that changed meanwhile is left out, and the others stay accepted.",
      data: full({ ...listed, accepted: { ...stringList, description: "The names it accepted." }, left: list(full({ name: text, why: text })) }),
      body: object({ skills: { ...list(object({ name: text, digest: version })), minItems: 1, maxItems: 50 }, shown: { ...flag, enum: [true], description: "The page showed every text and file of them." }, password }, ["skills", "password"]),
      responses: { ...refused, "409": { description: `${changed} Or one of them has to be opened and read first.` } } },
    { method: "GET", path: "/skills/{name}", sessionOnly: true, query: { digest: version }, summary: "Read one skill whole before a decision", data: paper,
      responses: { ...unknown, "400": refused["400"], "409": { description: changed } } },
    { method: "POST", path: "/skills/{name}/decision", ...write, summary: "Accept a skill, or remove it",
      description: "Removing moves a skill out of AMC's home into a folder of removed skills. Nothing is deleted, and accepting it again brings it back.",
      body: only({ decision: { ...text, enum: ["accept", "remove"] }, digest: version, password }),
      responses: { ...refused, ...unknown, "409": { description: `${changed} Or its place is taken, or AMC cannot read its records.` } } },
    { method: "POST", path: "/skills/check", sessionOnly: true, nativeIntent: true, summary: "Check the words of a skill while somebody writes them", description: "Saves nothing.",
      data: full({ file: orNull("The file that would be saved."), problem: orNull("What stands in the way."), preview: orNull("The text with its blanks filled from `typed`.") }),
      body: object({ name: text, ...words, typed: { ...text, description: "The words after the name." }, from: only({ name: text, digest: version }) }, ["name", "about", "text", "blanks"]),
      responses: { "400": refused["400"], "403": refused["403"], "409": { description: changed } } },
    { method: "POST", path: "/skills/{name}/text", ...write, summary: "Change the words of a skill, or make a copy of your own",
      description: "The other lines at the top and the other files stay. AMC sets the version before aside. With `as` it saves a copy under that name, and the original stays as it is.",
      body: object({ digest: version, ...words, as: { ...text, pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$" }, password }, ["digest", "about", "text", "blanks", "password"]),
      responses: { ...refused, "409": { description: `${changed} Or it belongs to another program, nobody accepted it yet, the text holds a key or was flagged, or the name is taken.` } } },
    { method: "POST", path: "/skills/look", ...write, summary: "Look which skills an address holds",
      description: "Writes a signed row, then fetches that one version with git. Shows the SKILL.md files and keeps nothing.",
      data: full({ address: text, host: text, version: text, ref: { ...text, description: "The branch or tag that was named, or empty." }, date: { ...text, description: "When this version was made, or empty." }, folder: text, skills: list(full({ folder: text, name: text, about: text, why: orNull("Why AMC cannot take it.") })), more: { ...integer, description: "How many more there are than the 200 it lists." } }),
      body: object({ ...from, password }), responses: { ...refused, ...notTaken } },
    { method: "POST", path: "/skills/take", ...write, data: took, summary: "Take chosen skills from an address", description: "Fetches the same version again and copies the chosen folders into AMC's own folder. Each copy waits for a person's reading. Nothing is replaced.",
      body: object({ ...from, ref: { ...text, description: "The `ref` of the look." }, chosen: { ...stringList, minItems: 1, maxItems: 50, description: "The folders of the skills, as /skills/look names them." }, password }, ["address", "version", "folder", "chosen", "password"]), responses: { ...refused, ...notTaken } },
    { method: "POST", path: "/skills/{name}/newer", ...write, summary: "Ask the address of a skill for its newest version",
      description: "Writes a signed row, then fetches the newest version of the branch or tag that the skill came from. Keeps nothing.",
      data: full({ name: text, address: text, host: text, version: text, date: text, digest: orNull("Null when nothing is different."), changed: list(full({ path: text, how: { ...text, enum: ["new", "changed", "gone"] } })),
        text: { ...text, description: "What is different in SKILL.md, as a unified diff." }, notes: stringList }),
      body: object({ password }), responses: { ...refused, ...notTaken } },
    { method: "POST", path: "/skills/{name}/renew", ...write, data: took, summary: "Take the newer version of a skill", description: "Fetches exactly the version that `/skills/{name}/newer` showed. The one from before stands among the removed skills, and the new one waits for a person's reading.",
      body: object({ version: text, digest: version, password }), responses: { ...refused, ...notTaken } },
    { method: "POST", path: "/skills/folder", ...write, data: took, summary: "Take one skill from a folder of this computer",
      body: object({ folder: text, files: { ...list(object({ path: { ...text, description: "Below the folder." }, content: { ...text, description: "In base64." } })), minItems: 1 }, password }), responses: { ...refused, ...notTaken } },
    { method: "POST", path: "/skills/{name}/file", ...write, summary: "Save a skill as one file, to give it to somebody",
      description: "A SKILL.md, or a ZIP of the folder with its signature. One that holds what looks like a key is refused. Without `sure`, warnings come back in place of the content.",
      data: full({ file: { ...text, description: "Its file name." }, warnings: { ...stringList, description: "Places that may name a person." }, content: orNull("In base64. Null when there are warnings and `sure` is false.") }),
      body: object({ digest: version, sure: flag }), responses: { ...refused, ...unknown, "409": { description: `${changed} Or it holds what looks like a key.` } } },
    { method: "POST", path: "/skills/{name}/by-itself", ...write, summary: "The same for one skill",
      body: object({ byItself: mayStart, digest: version, password }, ["byItself", "digest"]),
      responses: { ...refused, ...unknown, "409": { description: `${changed} Or its own file closes it, or the switch for all skills does.` } } }
  ]);
}
