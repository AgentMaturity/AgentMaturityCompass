// What a press on the settings page does. A setting of the person goes to their account or stays in this browser (api.js).
// A setting of the workspace goes into its signed file, and AMC asks first when the new value makes it less strict.
import { adoptView, apiNativeRequest, getCurrentUser, keepChoices } from "../api.js";
import { chosen, chosenHere, useChoices } from "../choices.js";
import { readApi } from "../hpKit.js";
import { fill, html } from "../look/html.js";
import { quiet } from "../look/boxes.js";
import { btn } from "../look/kit.js";
import { PARTS } from "./parts.js";
import { quietActs } from "./quietHours.js";
import { beganWith, controlOf, rowsOf, typedValue, valueWords } from "./rows.js";
import { asKept, beforeOf, changeSome, here, namesOf, planActs, saving, settingAt, UNDO } from "./several.js";
import { shortcutActs } from "./shortcuts.js";
import { suggested, SUGGEST } from "./suggest.js";
import { partView } from "./view.js";

export const readKept = () => readApi("/api/v1/policy/settings").catch(() => null);

/** `before` holds what the change replaced. Undo sends it back the same way, so a signed value is signed again and asks again. */
function saved(api, id, patch, before) {
  asKept(controlOf(id));
  api.draw({ ...patch, before });
  const one = settingAt(api, id), words = valueWords(one);
  api.toast(id !== SUGGEST ? `${one.title}${words && `: ${words}`}. Saved${one.file ? " for everybody here" : ""}.`
    : api.state.kept.start ? "Everybody here finds this as Usual here. Nobody’s settings changed." : "You suggest nothing now. Nobody’s settings changed.", { button: UNDO });
}
/** Whether AMC asks before a setting of the person takes this value. */
const asksFirst = (one, value) => one?.asks && value !== null && value !== one.control.default;
async function takeBack(api, values) {
  const ids = Object.keys(values), one = settingAt(api, ids[0]), asked = ids.find((id) => asksFirst(settingAt(api, id), values[id]));
  if (asked) { // this one asks again, after the others are back
    const { [asked]: value, ...others } = values;
    if (ids.length > 1) await takeBack(api, others);
    return change(api, asked, value);
  }
  if (one?.file) return changeKept(api, one, values[one.id]);
  await changeSome(api, values, `Taken back: ${namesOf(api, ids)}.`);
}

async function changeKept(api, one, value, confirmed) {
  const { seen } = api.state.kept.files.find(({ file }) => file === one.file);
  try {
    const kept = await saving(api, () => apiNativeRequest("/api/v1/policy/settings", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken,
      body: { values: { [one.id]: value }, seen, ...(confirmed && { confirmed: true }) } }));
    saved(api, one.id, { kept }, beforeOf(one));
  } catch (error) {
    if (error.code !== "WEAKER_NEEDS_YES") {
      if (error.code === "SETTINGS_CHANGED") api.set({ kept: await readKept() });
      throw error;
    }
    asKept(controlOf(one.id));
    api.draw({ weaker: { id: one.id, value } }); // the page shows what counts until the owner has said yes
    api.ask("Make AMC less strict?", error.message, html`${btn("Make it less strict", { act: "set-weaker" })}${btn("Leave it", { act: "amc-shut", quiet: true })}`);
  }
}

async function change(api, id, value, sure = false) {
  const one = settingAt(api, id);
  if (one.file) return changeKept(api, one, value);
  if (asksFirst(one, value) && !sure) {
    api.draw({ sure: { id, value } }); // as above: the page shows what counts until the person has said yes
    return api.ask(`${one.title}: ${valueWords({ ...one, value })}?`, one.asks, html`${btn("Leave it as it is", { act: "amc-shut" })}${btn("Turn this on", { act: "set-sure", cls: "stop" })}`);
  }
  const view = await saving(api, () => keepChoices({ [id]: value }));
  saved(api, id, { ...(view && { view }), here: here() }, beforeOf(one));
}

const givenAStart = ({ view }) => view.settings.some(({ start }) => start !== undefined);
const LOOK = ["look.theme", "look.depth"];
/** The menu of the person changes these two without this page, so the page takes over what they chose. */
export function followLook(api) {
  const settings = api.state.view.settings.map((one) => {
    if (one.from === "organisation" || !LOOK.includes(one.id)) return one;
    const value = chosen(one.id) ?? beganWith(one);
    return { ...one, value, from: value === beganWith(one) ? "default" : "you" };
  });
  api.draw({ view: { ...api.state.view, settings }, here: here() });
}

/** Only the right side: the words in the field stay as the person types them. */
export function drawPart(api) {
  const part = document.getElementById("set-part");
  if (part && !api.state.at.first) fill(part, partView(api.state));
  for (const link of document.querySelectorAll(".s-parts a")) {
    if (link.hash === `#${api.state.at.part}` && !api.state.mine && !api.state.typed) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
}

/** A group, or what the person changed, takes the place of what was looked for. */
export function open(api, patch) {
  const find = document.getElementById("set-find");
  if (find) find.value = "";
  api.draw({ typed: "", ...patch });
}

/** A pick list or a number, as soon as the person has chosen. */
export function changed(api, field) {
  const one = settingAt(api, field.dataset.setting);
  if (!one || ["text", "list", "map"].includes(one.control.kind)) return undefined;
  if (!field.checkValidity()) { field.reportValidity(); return undefined; }
  return change(api, one.id, one.control.kind === "number" ? typedValue(one, field.value) : field.value);
}

export const acts = {
  ...Object.assign({}, ...PARTS.map((part) => part.acts)), ...planActs, ...shortcutActs(change), ...quietActs(change),
  "set-switch": (id, _, api) => change(api, id, !settingAt(api, id).value),
  "set-choice": (named, _, api) => change(api, named.split("=", 1)[0], named.slice(named.indexOf("=") + 1)),
  "set-tick"(named, _, api) {
    const [id, key] = named.split("="), { value } = settingAt(api, id);
    return change(api, id, value.includes(key) ? value.filter((one) => one !== key) : [...value, key]);
  },
  "set-words": (id, form, api) => change(api, id, typedValue(settingAt(api, id), form.elements.words.value)),
  async "set-suggest"(_, form, api) {
    const values = suggested(api.state, new Set([...form.querySelectorAll("[name=take]:checked")].map((box) => box.value)));
    if (Object.keys(values).length === 0) return api.toast("Tick at least one line.");
    api.shut();
    await change(api, SUGGEST, values);
  },
  "set-suggest-none": (_, __, api) => change(api, SUGGEST, null),
  async "set-back"(id, _, api) {
    await change(api, id, null);
    (controlOf(id) ?? document.querySelector("[data-act=set-mine]"))?.focus({ preventScroll: true }); // the button is gone, and in this list the row as well
  },
  async "set-weaker"(_, __, api) {
    const { id, value } = api.state.weaker;
    api.shut();
    await changeKept(api, settingAt(api, id), value, true);
  },
  async "set-sure"(_, __, api) {
    const { id, value } = api.state.sure;
    api.shut();
    await change(api, id, value, true);
  },
  async "set-undo"(_, __, api) {
    const { before } = api.state;
    quiet();
    api.set({ before: null });
    if (before && Object.keys(before).length > 0) await takeBack(api, before);
  },
  "set-undo-last": (_, __, api) => takeBack(api, api.state.view.before),
  "set-mine": (_, __, api) => open(api, { mine: !api.state.mine }),
  "set-all-back": (_, __, api) => api.ask("Put everything back?", `All your settings go back to ${givenAStart(api.state) ? "what your organisation or AMC began with" : "what AMC came with"}. Your chats, your agents and the rules of the workspace stay as they are.`,
    html`${btn("Put everything back", { act: "set-all-back-yes", go: true })}${btn("Keep my settings", { act: "amc-shut", quiet: true })}`),
  async "set-all-back-yes"(_, __, api) {
    const view = getCurrentUser()?.settings === undefined ? null
      : await apiNativeRequest("/api/v1/settings", { method: "DELETE", nativeCsrfToken: api.me.nativeCsrfToken, body: { confirmed: true } });
    const before = Object.fromEntries(rowsOf(api.state).filter(({ from }) => from === "you").map(({ id, value }) => [id, value]));
    if (view) adoptView(view);
    else useChoices(Object.fromEntries(Object.keys(chosenHere()).map((id) => [id, null])));
    document.querySelectorAll("[data-setting]").forEach(asKept);
    api.shut();
    api.draw({ ...(view && { view }), here: {}, mine: false, before });
    api.toast("All settings are back.", { button: UNDO });
  }
};
