/** /api/v1/addons in Studio's API description. src/api/pluginAddons.ts answers it and docs/PLUGINS.md explains it. */
import { flag, full, integer, list, object, only, protectedEndpoints, text, type Paths } from "../studio/protectedOpenapi.js";

const orNull = (description: string) => ({ type: ["string", "null"], description });
const password = { ...text, format: "password", minLength: 1, maxLength: 1_024, description: "The owner's own password, checked again. It is never written down." };
const mark = (description: string) => ({ ...text, pattern: "^[a-f0-9]{64}$", description });
const address = { ...text, maxLength: 2_200, description: "An https address of a repository, or a link to one version of it." };
const version = { ...text, maxLength: 100, description: "The whole commit, 40 letters and digits. Empty when the link names it." };
const plugin = full({
  name: text, state: { ...text, enum: ["on", "off", "changed", "gone"], description: "`changed`: its manifest is another one than on the day it was added, so nothing of it loads." },
  address: orNull("Null for a plugin from a folder of this computer."), version: orNull("The commit."), folder: text, addedAt: text, mark: mark("The fingerprint of the manifest that a person added."),
  work: { ...integer, description: "Skills that work." }, wait: { ...integer, description: "Skills that wait for a person." }, refused: { ...integer, description: "Skills that AMC refuses." },
  leaves: { ...text, description: "What it brings and AMC does not start, as a sentence." }
});
const changes = { ...list(text), description: "What it changes, in sentences." };
const native = full({
  broken: { ...flag, description: "AMC cannot read or check its own list, so it shows nothing of it." },
  addons: list(full({ id: text, name: text, about: text, maker: text, version: text, addedAt: text, place: orNull("The place that it came from. Null when that place is not in the list any more."), key: mark("The key of its maker."), changes,
    off: flag, offNeedsTwo: { ...flag, description: "It brings rules or tests, or AMC cannot see what it brings, so two people decide about switching it off." },
    works: { ...flag, description: "False when AMC cannot check or read it, or when another one brings the same. It uses nothing of it then." } })),
  places: list(full({ id: text, address: text, key: mark("The key of the place.") })),
  requests: list(full({ id: { ...text, description: "For `POST /plugins/execute`." }, action: { ...text, enum: ["install", "upgrade", "remove", "off", "on"] }, addon: text, name: text, version: orNull("Null when it names none."), askedAt: text,
    state: { ...text, enum: ["waiting", "ready", "no", "late", "broken"], description: "`ready`: enough people said yes. `late`: nobody decided in time." }, said: integer, needed: integer, changes }))
});
const addons = full({ plugins: list(plugin), native: { ...native, description: "The add-ons for AMC itself." }, counts: { ...text, description: "When a change of them counts." } });
const found = full({
  name: text, address: text, host: text, version: text, ref: { ...text, description: "The branch or tag that was named, or empty." }, date: { ...text, description: "When this version was made, or empty." }, files: integer, bytes: integer, mark: mark("The fingerprint of all its files."), skills: list(full({ name: text, about: text })), skillCount: integer, leaves: text,
  instead: { ...full({ address: orNull("Null for a folder."), version: orNull("Null for a folder."), folder: text }), nullable: true, description: "The plugin of this name that goes away for this one." },
  changed: { ...list(full({ path: text, how: { ...text, enum: ["new", "changed", "gone"] } })), nullable: true, description: "What is not the same as in that one. Null without one." }
});
const responses = {
  "400": { description: "AMC did not understand the request." },
  "403": { description: "Not an owner with an account at this computer, an AI's process, a wrong password, or records that do not verify." },
  "409": { description: "The plugin is not in a state for this step, the address gave other files than before, or AMC could not fetch it. Nothing was changed." },
  "429": { description: "Too many wrong passwords. Retry-After says how many seconds to wait." }
};
const write = { method: "POST", sessionOnly: true, nativeIntent: true, responses } as const;

export function addonsOperations(): Paths {
  return protectedEndpoints("Add-ons", [
    { method: "GET", path: "/addons", sessionOnly: true, summary: "Read the plugins of Claude Code that a person added, the add-ons for AMC itself, and what waits", data: addons, description: "Only a workspace owner on this computer can read them." },
    { ...write, path: "/addons/look", data: found, summary: "Fetch a plugin and show what is in it", description: "Writes a signed row first. Keeps nothing and starts nothing.", body: only({ address, version, password }) },
    { ...write, path: "/addons/add", data: addons, summary: "Fetch the same version again and keep it", description: "Its skills wait until a person accepts each one. A plugin of this name that is here already is set aside.",
      body: object({ address, version, ref: { ...text, description: "The `ref` of the look." }, mark: mark("What `POST /addons/look` returned."), password }, ["address", "version", "mark", "password"]) },
    { ...write, path: "/addons/native/switch", data: addons, summary: "Switch an add-on for AMC off or on", description: "Off counts at once when the add-on brings no rules and no tests. Everything else becomes a request that people decide about in Approvals.",
      body: only({ decision: { ...text, enum: ["on", "off"] }, id: text, version: { ...text, description: "The version that the person looks at." }, password }) },
    { ...write, path: "/addons/decision", data: addons, summary: "Switch a plugin off or on, or remove it", description: "Removing sets the copy that AMC fetched aside. A folder of this computer stays where it is.",
      body: only({ decision: { ...text, enum: ["on", "off", "remove"] }, name: text, mark: mark("The `mark` of the plugin that the person looks at."), password }) }
  ]);
}
