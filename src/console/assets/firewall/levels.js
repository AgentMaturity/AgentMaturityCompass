// The two levels and the five kinds of risk of the filter (src/settings/kept/firewall.ts), with five examples that
// AMC judges with what stands on the screen, before anything is saved. Only an owner changes them.
import { apiNativeRequest, apiPost, getCurrentUser } from "../api.js";
import { el, fill, readApi } from "../hpKit.js";

const FILE = ".amc/firewall/policy.json", LEVELS = { "filter.warn-from": ["warnAt", "Warn from"], "filter.refuse-from": ["blockAt", "Refuse from"] };
const KINDS = { "filter.injection": "promptInjection", "filter.keys": "secretExposure", "filter.destroy": "destructiveAction", "filter.personal": "piiLeakage", "filter.long": "payloadAnomaly" };
const DOES = { allow: "passes", warn: "a warning", block: "refused" };

const levelRow = (one, off) => el("label", { class: "filter-level" }, el("span", { text: LEVELS[one.id][1] }),
  el("input", { type: "range", min: 1, max: 100, step: 1, value: one.value, "data-setting": one.id, disabled: off }), el("output", { text: one.value }));
const kindRow = (one, off) => el("label", { class: "check" }, el("input", { type: "checkbox", "data-setting": one.id, checked: one.value, disabled: off }),
  el("span", {}, el("strong", { text: one.title }), `. ${one.help}`));
const onScreen = (box) => Object.fromEntries([...box.querySelectorAll("[data-setting]")].map((field) => [field.dataset.setting, field.type === "checkbox" ? field.checked : Number(field.value)]));

/** `levels` gets the form, `examples` the five buttons. `use` puts the text of one into the field of "Try a message". */
export async function strictness({ levels, examples, use }) {
  const kept = await readApi("/api/v1/policy/settings").catch(() => null), file = kept?.files.find((one) => one.file === FILE);
  if (!file || file.seen === null) return fill(levels, el("p", { class: "muted", text: file?.problem ?? "AMC could not read how strict the filter is. Reload the page." }));
  const mine = kept.settings.filter((one) => one.file === FILE), off = !getCurrentUser()?.roles?.includes("OWNER");
  const said = el("p", { role: "status" }), save = el("button", { type: "submit", disabled: true, text: "Save how strict" });
  const form = el("form", { class: "filter-levels" }, mine.filter(({ id }) => LEVELS[id]).map((one) => levelRow(one, off)), el("fieldset", {}, el("legend", { text: "What the filter looks for" }),
    mine.filter(({ id }) => KINDS[id]).map((one) => kindRow(one, off))), off ? el("p", { class: "muted", text: "Only an owner changes this." }) : el("div", { class: "row filter-save" }, save), said);

  let asked = 0;
  const tryThem = async () => {
    const now = onScreen(form), turn = ++asked;
    try {
      const { mode, examples: judged } = (await apiPost("/api/v1/firewall/check", { examples: true, ...(!off && { thresholds: Object.fromEntries(Object.entries(LEVELS).map(([id, [name]]) => [name, now[id]])),
        rules: Object.fromEntries(Object.entries(KINDS).map(([id, name]) => [name, now[id]])) }) })).data;
      if (turn !== asked) return; // a later move has asked again
      fill(examples, el("p", { class: "muted", text: `Examples. Press one to put it into the field.${mode === "block" ? "" : " Each says what happens in the mode Block."}` }),
        judged.map(({ title, text, risk, action }) => el("button", { type: "button", class: "secondary", on: { click: () => use(text) } }, title, el("small", { text: `Risk ${risk}: ${DOES[action]}` }))));
      said.textContent = "";
    } catch (error) { if (turn === asked) said.textContent = error.message; }
  };
  const store = async (confirmed) => {
    const now = onScreen(form), values = Object.fromEntries(mine.filter((one) => now[one.id] !== one.value).map(({ id }) => [id, now[id]]));
    save.disabled = true;
    try {
      await apiNativeRequest("/api/v1/policy/settings", { method: "POST", nativeCsrfToken: getCurrentUser()?.nativeCsrfToken, body: { values, seen: file.seen, ...(confirmed && { confirmed: true }) } });
      await strictness({ levels, examples, use });
      levels.querySelector("[role=status]").textContent = "Saved for everybody here.";
    } catch (error) {
      save.disabled = false;
      fill(said, `${error.message} `, error.code === "WEAKER_NEEDS_YES" && el("button", { type: "button", class: "secondary", on: { click: () => void store(true) }, text: "Make it less strict" }));
    }
  };
  form.addEventListener("input", ({ target }) => {
    if (target.type === "range") target.nextElementSibling.textContent = target.value;
    const now = onScreen(form);
    save.disabled = mine.every((one) => now[one.id] === one.value);
  });
  form.addEventListener("change", () => void tryThem());
  form.addEventListener("submit", (event) => { event.preventDefault(); void store(false); });
  fill(levels, form);
  await tryThem();
}
