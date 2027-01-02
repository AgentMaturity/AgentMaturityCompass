// A folder or an address for the agents of this folder: the change in the signed list of tools, then the owner's yes.
import { change, writes } from "../mine/common.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";

const LOST = { "fs.read": "read files", "fs.write": "make files", "fs.edit": "change files", apply_patch: "change files", web_fetch: "open web pages", "http.fetch": "send requests to web addresses" };
const named = ({ place }) => place.replace(/^\.\//, "").replace(/\/?\*\*$/, "") || "the whole folder of this workspace";
const kindOf = (step) => step.give ?? step.take;
const does = (step) => kindOf(step) === "web" ? `open pages at ${named(step)}` : step.give && !step.save ? `read files in ${named(step)}` : step.give ? `read, make and change files in ${named(step)}` : `use ${named(step)}`;
const list = (words) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`;

/** A longer change starts closed, so that the question and the button stand on one screen. */
const SHORT = 12;
export function changeBox({ step, seen }) {
  const lines = seen.diff.split("\n").filter((line) => /^[+-]/.test(line)).length;
  const gone = [...new Set(seen.gone.map((tool) => LOST[tool] ?? `use ${tool}`))];
  return html`<h2 tabindex="-1">${step.give ? `Agents may ${does(step)}?` : `Take ${named(step)} away from agents?`}</h2>
    ${gone.length > 0 && html`<p>This is their last place. After this, agents can no longer ${list(gone)} here.</p>`}
    ${seen.still && html`<p>Another line in the list covers this place too, so agents may go on using it.</p>`}
    ${seen.tried && html`<p>The rules of this folder only try this out. AMC checks each ${kindOf(step) === "web" ? "request and writes it down, and sends nothing" : "change to a file and writes it down, and saves nothing"}.</p>`}
    ${step.give === "folder" && html`<p>Closed files in it stay closed.</p>`}
    <details${lines <= SHORT && html` open`}><summary>What changes in .amc/tools.yaml: ${lines === 1 ? "one line" : `${lines} lines`}</summary><pre tabindex="0" aria-label="What changes in .amc/tools.yaml">${seen.diff}</pre></details>
    <p>Chats that are open in this folder cannot go on after this. A new chat starts with the new tools.</p>
    <form data-act="placeSign"><label class="field-in" for="place-word">Your password</label>
      <input id="place-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
      <div class="actions"><button type="submit" class="btn go">Sign this change</button>${btn("Change nothing", { act: "amc-shut" })}</div></form>`;
}

async function look(api, step) {
  const seen = await change(api, "mcp/servers/place", { step });
  if (seen.state === "already") return api.draw({ result: `Agents may ${does(step)} already. Nothing has to change.` });
  api.set({ placing: { step, seen } });
  api.show(changeBox({ step, seen }), { label: "Sign a change", look: "ask" });
}

export const placeActs = writes({
  placeGive: (_, form, api) => {
    const { kind, write } = api.state, place = form.elements.namedItem("place").value.trim();
    return look(api, kind === "web" ? { give: "web", place } : { give: "folder", place, save: write === "save" });
  },
  placeTake: (value, _, api) => look(api, { take: value.slice(0, value.indexOf(" ")), place: value.slice(value.indexOf(" ") + 1) }),
  placeSign: async (_, form, api) => {
    const field = form.elements.password, password = field.value, { step, seen } = api.state.placing;
    field.value = "";
    await change(api, "mcp/servers/place/sign", { step, digest: seen.digest, password });
    api.shut();
    if (step.give) return api.draw({ placing: null, result: `Signed. Agents may ${does(step)}. Start a new chat to use it.` });
    api.draw({ placing: null, removed: `${seen.still ? "One line is out of the list. Another line still covers" : "Agents no longer have"} ${named(step)}.` });
  }
});
