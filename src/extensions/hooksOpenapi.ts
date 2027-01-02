/** /api/v1/hooks in Studio's API description. hooksRouter.ts answers it and docs/NATIVE_HOOKS.md explains it. */
import { NATIVE_COMMAND_HOOK_EVENTS } from "./nativeCommandHookConfig.js";
import { flag, full, integer, list, object, only, protectedEndpoints, stringList, text, type Paths } from "../studio/protectedOpenapi.js";

const orNull = (description: string) => ({ type: ["string", "null"], description });
const version = { ...text, pattern: "^[a-f0-9]{64}$", description: "The fingerprint of the version that the person read, with all its files." };
const password = { ...text, format: "password", minLength: 1, maxLength: 1_024, description: "The owner's own password, checked again. It is never written down." };
const hidden = { ...integer, description: "How many signs that nobody can see stand in the text as their numbers, such as `[U+202E]`." };
const card = full({
  id: { ...text, description: "The event and its number there, such as `PreToolUse:1`." }, sentence: { ...text, description: "When it runs, which program, and whether it may refuse." }, mayRefuse: flag,
  misses: { ...full({ all: { ...flag, description: "No tool here can have any of its names, so it never runs." }, words: text }), nullable: true, description: "Names it listens to that no tool of AMC has. Null when all of them fit." },
  stopped: orNull("Why AMC does not start it in this folder, for a hook that the person keeps for all folders. Null for every other hook, and when it starts."), off: { ...flag, description: "Somebody switched it off." }, program: text,
  file: orNull("Its file in the folder. Null for a program that stands somewhere else."), command: stringList, matcher: { ...text, description: "The tools it listens to, as written in the file." }, seconds: integer,
  notes: list(full({ name: text, text }))
});
const own = {
  state: { ...text, enum: ["none", "works", "off", "folder-not-trusted", "turned-off", "waiting", "changed", "invalid", "gone"] }, why: { ...text, description: "What this state means, and what a person can do." },
  path: text, mark: orNull("The fingerprint of exactly this version. Null when there is nothing that can be trusted."), trustedBefore: { ...flag, description: "Somebody trusted hooks of this folder on this computer." },
  hooks: list(card), allOff: { ...flag, description: "One word at the top of the file switches all of them off." }, files: list(full({ path: text, sha256: text, bytes: integer, text: orNull("Null when AMC does not show it."), hidden })),
  changed: { ...full({ kept: { ...flag, description: "AMC kept the texts of last time." }, files: list(full({ path: text, diff: orNull("The lines that are different. Null when AMC cannot tell.") })) }), nullable: true },
  counts: { ...text, description: "When a change of them counts." }
};
const hooks = full({ ...own, organisation: { ...full({ label: text, why: text, works: flag, hooks: list(card) }), nullable: true },
  mine: { ...full({ ...own, here: { ...flag, description: "They run in this folder." }, leftOut: orNull("Why none of them can run in this folder.") }), description: "The hooks that the person keeps for all folders. They stand in the AMC home." } });
const everywhere = { ...flag, description: "The person's hooks for all folders, not the ones of this folder." };
const tried = full({ answer: { ...text, enum: ["refused", "asks", "lets-through", "watched", "failed"] }, reason: text, milliseconds: integer, exitCode: { type: ["integer", "null"] },
  messages: { ...text, description: "The first 256 characters of what it wrote to its error output, without keys." }, tool: orNull("The made-up tool it was tried with.") });
const formatter = full({ name: text, path: text, endings: stringList, note: orNull("What to know before choosing it.") });
const choice = (kind: string, properties: Record<string, Record<string, unknown>>) => only({ kind: { ...text, enum: [kind] }, ...properties });
const form = { oneOf: [
  choice("format", { formatter: { ...text, description: "One of the names that `GET /hooks/form` returned." } }),
  choice("keep", { names: { ...stringList, minItems: 1, maxItems: 20, description: "Files and folders, such as `.env`, `*.pem` or `letters/private`." } }),
  choice("import", { ids: { ...stringList, minItems: 1, description: "Hooks that `GET /hooks/import` returned." } }),
  choice("own", { event: { ...text, enum: [...NATIVE_COMMAND_HOOK_EVENTS] }, tools: { ...text, description: "Exact names, or the start of a name with `*`. Empty for every tool." }, seconds: { ...integer, minimum: 1, maximum: 60 },
    runs: { oneOf: [only({ by: { ...text, enum: ["program"] }, path: { ...text, description: "The whole path of a program outside the folder." } }),
      only({ by: { ...text, enum: ["script"] }, language: { ...text, enum: ["sh", "node", "python3"] }, text })] } })
] };
const newHook = full({ sentence: text, why: orNull("What a ready hook is for."), writes: list(full({ path: text, text, bytes: integer, hidden })), beside: list(full({ path: text, text: orNull("Null when AMC does not show it."), hidden })), warnings: stringList,
  counts: { ...text, description: "When it counts, and what happens to the chats that are open." }, mark: { ...text, description: "The fingerprint of the version that comes out, with every file." } });
const found = full({ id: text, program: { ...text, enum: ["Claude Code", "Codex"] }, place: text, event: text, tools: text, line: orNull("Null when AMC does not show it because of a key."), verdict: { ...text, enum: ["fits", "changed", "no"] },
  notes: { ...stringList, description: "What is different in AMC, or why it does not fit." }, ready: { ...flag, description: "The ready hook for changed files may do the same." },
  everywhere: { ...flag, description: "It stands in the home folder and needs nothing of a project, so it can count in all folders of the person." }, taken: { ...flag, description: "AMC has a copy of it already." } });
const refused = {
  "400": { description: "AMC did not understand the request." },
  "403": { description: "Not an owner with an account at this computer, an AI's process, a wrong password, or records that do not verify." },
  "429": { description: "Too many wrong passwords. Retry-After says how many seconds to wait." }
};
const changed = "The files changed while the person was reading, or the hooks are not in a state for this step.";

export function hooksOperations(): Paths {
  return protectedEndpoints("Hooks", [
    { method: "GET", path: "/hooks", sessionOnly: true, summary: "Read the hooks of this folder and whether they run", data: hooks,
      description: "Only a workspace owner on this computer can read them. The answer holds the text of the hooks file and of every file beside it that AMC can show." },
    { method: "POST", path: "/hooks/decision", sessionOnly: true, nativeIntent: true, data: hooks, summary: "Trust this version of the hooks, or take the trust back",
      description: "A trusted hook runs with the rights of the person, outside the fence. After the trust is taken back, AMC refuses every action of an AI in this folder while the file is there.",
      body: object({ decision: { ...text, enum: ["trust", "untrust"] }, mark: version, password, everywhere }, ["decision", "password"]), responses: { ...refused, "409": { description: changed } } },
    { method: "POST", path: "/hooks/switch", sessionOnly: true, nativeIntent: true, data: hooks, summary: "Switch one hook off or on, or all of them for now",
      description: "Only in a version that somebody trusts. AMC writes the word into the hooks file and trusts the new version. Without `hook` it counts for all of them.",
      body: object({ hook: { ...text, description: "Its id, such as `PreToolUse:1`." }, off: flag, mark: version, password, everywhere }, ["off", "mark", "password"]), responses: { ...refused, "409": { description: changed } } },
    { method: "POST", path: "/hooks/here", sessionOnly: true, nativeIntent: true, data: hooks, summary: "Switch the person's hooks for all folders on or off in this folder",
      description: "In the other folders they stay as they are.", body: only({ on: flag, password }), responses: { ...refused, "409": { description: changed } } },
    { method: "GET", path: "/hooks/form", sessionOnly: true, summary: "Read what a new hook can start from", data: full({ not: orNull("Why nobody can add a hook here now."), notEverywhere: orNull("Why nobody can add a hook for all folders now."), formatters: list(formatter) }),
      description: "The programs that put files in order and stand on this computer, outside the folder." },
    { method: "POST", path: "/hooks/form", sessionOnly: true, nativeIntent: true, data: newHook, summary: "Show the hook that a form makes",
      description: "Writes nothing. The answer holds exactly the files that `POST /hooks/add` writes for the same form.", body: object({ form, everywhere }, ["form"]), responses: { "400": refused["400"], "403": refused["403"], "409": { description: "AMC cannot make this hook. The answer says why." } } },
    { method: "POST", path: "/hooks/add", sessionOnly: true, nativeIntent: true, data: hooks, summary: "Write a new hook and trust exactly that version",
      description: "AMC makes the files once more from the form. Their fingerprint has to be the one that the person read.", body: object({ form, mark: version, password, everywhere }, ["form", "mark", "password"]), responses: { ...refused, "409": { description: changed } } },
    { method: "GET", path: "/hooks/import", sessionOnly: true, summary: "Read the hooks of Claude Code and Codex and what each would do in AMC", description: "Starts nothing and writes nothing. `POST /hooks/form` and `POST /hooks/add` take the chosen ones over.",
      data: full({ hooks: list(found), closed: list(full({ place: text, why: text })), not: orNull("Why nobody can add a hook here now."), notEverywhere: orNull("Why a copy cannot count in all folders now."),
        last: { ...full({ hooks: integer, at: integer }), nullable: true, description: "What can be taken back in this folder." }, lastEverywhere: { ...full({ hooks: integer, at: integer }), nullable: true, description: "What can be taken back among the hooks for all folders." } }) },
    { method: "POST", path: "/hooks/import/undo", sessionOnly: true, nativeIntent: true, data: hooks, summary: "Take the last hooks from another program back",
      description: "Only while nobody changed the hooks since. AMC sets the copies aside and uses the file from before again.", body: object({ password, everywhere }, ["password"]), responses: { ...refused, "409": { description: changed } } },
    { method: "POST", path: "/hooks/try", sessionOnly: true, nativeIntent: true, data: tried, summary: "Try one trusted hook with a made-up action",
      description: "The program really runs. A signed row is written before it starts.", body: object({ hook: text, mark: version, everywhere }, ["hook", "mark"]), responses: { "400": refused["400"], "403": refused["403"], "409": { description: changed } } }
  ]);
}
