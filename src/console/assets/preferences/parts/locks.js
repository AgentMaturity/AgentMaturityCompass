// How the records lie on the disk: locked or not, after a power cut, and in which place.
import { apiNativeRequest } from "../../api.js";
import { html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { time } from "../../self/facts.js";
import { close } from "../../self/parts.js";
import { note } from "./note.js";

const PATH = "/api/v1/keeping/locks";
const isOwner = (me) => me.roles?.includes("OWNER") === true;
const DAY = 86_400_000;

function words({ words: locked, notes, key, keyDays }) {
  if (!locked) return "The words of chats and calls lie open on this disk. Whoever can read the folder can read them.";
  const what = notes ? "The words of chats and calls and AMC's own notes are locked on this disk." : "The words of chats and calls are locked on this disk. AMC's own short notes are not.";
  if (!key) return what;
  if (!key.trusted) return `${what} AMC cannot check who made the key.`;
  const old = Date.now() - key.madeTs > keyDays * DAY;
  return `${what} The key is from ${time(key.madeTs)}.${old ? ` That is more than ${keyDays} days ago.` : ""}`;
}
const power = ({ powerCut }) => powerCut ? "AMC goes on only after the disk has written a record. A power cut loses none that was finished."
  : "This computer may still hold the last records in memory when the power goes. An administrator changes that with security.durability in amc.config.yaml.";
const place = ({ place: where, outsideTs }) => `${where === "here" ? "In this workspace on this computer." : "The list of records is in a shared database, so a copy of the workspace does not hold it."}${
  outsideTs === null ? "" : ` Archive files last went to storage outside on ${time(outsideTs)}.`}`;

export const locks = {
  id: "locks", group: "records",
  load: async (me) => isOwner(me) ? apiNativeRequest(PATH) : {},
  lines: (data, { me }) => !isOwner(me) || !data?.keyDays ? [] : [
    { title: "Locks on the words", text: words(data), pro: true, find: "encryption encrypted at rest key rotate lock blobs", control: data.words && btn("Make a new key", { act: "locks-ask" }) },
    { title: "After a power cut", text: power(data), pro: true, find: "power loss crash durability fsync" },
    { title: "Where the records are", text: place(data), pro: true, find: "postgres database sqlite storage s3 bucket worm" }
  ],
  acts: {
    "locks-ask": (_, __, api) => api.ask("Make a new key?", "AMC locks new words with it. The older words stay as they are, and AMC keeps the older keys to read them.",
      html`<div class="actions">${btn("Make a new key", { act: "locks-key", go: true })}${close("Cancel")}</div>`),
    async "locks-key"(_, __, api) {
      const now = await apiNativeRequest(`${PATH}/key`, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: {} });
      api.shut();
      note(api, "locks", now);
      api.toast("New words get a new key from now on.");
    }
  }
};
