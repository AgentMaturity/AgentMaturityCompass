import { apiPost } from "../api.js";
import { readApi } from "../hpKit.js";
import { stillHere } from "../self/reads.js";
import { ask, PATH, why } from "./ownYes.js";
import { owner } from "../self/facts.js";
import { checkForm, foundForm } from "./myChecks.js";
import { bringForm, broughtForm, commandsForm, mayReadEarlier, review, sentencesForm } from "./view.js";

const SENTENCES = `${PATH}/sentences`;
export const load = async ({ me }) => ({ me, tried: null, rules: await readApi(PATH).catch(() => null),
  agents: await readApi("/api/v1/fleet/agents").then(({ agents }) => agents, () => []),
  wanted: await readApi("/api/v1/fence/reached").then(({ wanted }) => wanted, () => []), earlier: mayReadEarlier(me) ? await readApi(`${PATH}/earlier`).then(({ lists }) => lists, () => null) : [], message: "", readOnly: false,
  sentences: owner(me) ? await readApi(SENTENCES).then(({ ready }) => ready.filter(({ list }) => list === "never").length, () => 0) : 0, asked: null, which: "", at: Date.now() });

/** The list that stands open, so that it stays open after an answer. */
const opened = () => document.querySelector(".i-which[open]")?.id.replace("which-", "") ?? "";

/** One at a time, for the person who opened the page. After a refusal the page shows what counts now. */
const write = act => async (value, target, api) => {
  if (api.state.busy) return;
  api.set({ busy: true });
  try { if (await stillHere(api)) await act(value, target, api); }
  catch (error) {
    api.shut();
    api.draw({ ...await load(api), message: why(error), which: opened() });
  } finally { api.set({ busy: false }); }
};

/** Shows what would change. The owner signs exactly that, or nothing. */
async function read(change, api) {
  const seen = await ask(api, { change });
  api.set({ asked: { change, seen } });
  api.show(review(seen, change), { label: "Read what changes", look: "ask" });
}

export const acts = {
  switch: write((value, _button, api) => read(JSON.parse(value), api)),
  commands: write((_value, _button, api) => { api.show(commandsForm(api.state.rules.commands, api.state.rules.sites?.ownYes, api.state.rules.reach?.sets), { label: "Let agents run commands", look: "ask" }); }),
  askCommands: write((_value, form, api) => {
    const fields = new FormData(form), ownYes = fields.has("ownYes"), looking = fields.has("looking");
    if (looking && form.elements.ownYes && !ownYes) return api.toast("Looking around without asking needs your own yes. Tick that too, or leave both.");
    return read({ commands: true, ownYes, ownYesWeb: fields.has("ownYesWeb"), looking, sets: fields.getAll("sets") }, api);
  }),
  addRule: write((_value, form, api) => {
    const fields = new FormData(form), chosen = fields.get("list"), hidden = ["starts", "exact"].includes(chosen) && document.documentElement.dataset.depth !== "pro", list = hidden || !chosen ? "never" : chosen;
    api.set({ list }); // after a refusal the choice still stands beside the words
    return read({ rule: { list, text: String(fields.get("text")), on: true } }, api);
  }),
  sentences: write(async (_value, _button, api) => {
    const said = await readApi(SENTENCES);
    api.set({ said: said.ready });
    api.show(sentencesForm(said), { label: "Rules in your own sentences", look: "ask" });
  }),
  askSentences: write((_value, form, api) => {
    const picked = new FormData(form).getAll("said").map(i => api.state.said[Number(i)]);
    if (picked.length === 0) return api.toast("Tick a sentence first.");
    return read({ sentences: picked.map(({ id, sha256 }) => ({ id, sha256 })) }, api);
  }),
  bring: write((_value, _button, api) => { api.show(bringForm(), { label: "Bring rules from Claude Code or Codex", look: "ask" }); }),
  readBring: write(async (_value, form, api) => {
    const chosen = form.elements.file.files[0];
    if (!chosen) return;
    if (chosen.size > 256 * 1024) return api.toast("This file is larger than 256 KB. AMC does not read it.");
    const file = { file: chosen.name, text: await chosen.text() }, brought = await apiPost(`${PATH}/bring`, file).then(({ data }) => data);
    api.set({ brought: { file, rules: brought.rules } });
    api.show(broughtForm(brought), { label: "Rules in this file", look: "ask" });
  }),
  askBring: write((_value, form, api) => {
    const { file, rules } = api.state.brought, picked = new FormData(form).getAll("brought").map(i => rules[Number(i)].id);
    if (picked.length === 0) return api.toast("Tick a rule first.");
    return read({ bring: { ...file, rules: picked } }, api);
  }),
  /** Anybody who reads the page may ask. A look changes nothing, so it needs no owner. */
  tryIt: async (_value, form, api) => {
    if (api.state.busy) return;
    const fields = new FormData(form), text = String(fields.get("text")).trim(), agent = document.documentElement.dataset.depth === "pro" ? fields.get("agent") || undefined : undefined;
    api.set({ busy: true });
    const tried = await apiPost(`${PATH}/try`, { text, ...(agent && { agentId: agent }) }).then(({ data }) => ({ ...data, text }), error => ({ why: why(error) }));
    api.set({ busy: false });
    api.draw({ tried, agent, message: "" }); // an older message above would keep the answer from being read aloud
  },
  closeName: write((_value, form, api) => read({ closed: { name: String(new FormData(form).get("name")), on: true } }, api)),
  addReach: write((_value, form, api) => read({ reach: { name: String(new FormData(form).get("name")), on: true } }, api)),
  addFolder: write((_value, form, api) => { const { path, agent } = Object.fromEntries(new FormData(form)); return read({ folder: { path, agent, on: true } }, api); }),
  addPort: write((_value, form, api) => read({ servers: { port: Number(new FormData(form).get("port")), on: true } }, api)),
  checkForm: write((id, _button, api) => { api.show(checkForm(api.state.rules.checks.checks.find(one => one.id === id)), { label: id ? "Change this check" : "Add a check", look: "ask" }); }),
  askCheck: write((id, form, api) => {
    const { command, title, kind, minutes, fix } = Object.fromEntries(new FormData(form));
    return read({ checks: { keep: [{ command, title, kind, minutes: Number(minutes), fix }], ...(id && { instead: id }) } }, api);
  }),
  findChecks: write(async (_value, _button, api) => {
    const seen = await readApi(`${PATH}/checks`);
    api.set({ found: seen.found });
    api.show(foundForm(seen, 8 - api.state.rules.checks.checks.length), { label: "Checks of this project", look: "ask" });
  }),
  askFound: write((_value, form, api) => {
    const picked = new FormData(form).getAll("found").map(i => api.state.found[Number(i)]);
    if (picked.length === 0) return api.toast("Tick a check first.");
    return read({ checks: { keep: picked.map(({ command, kind }) => ({ command, kind })) } }, api);
  }),
  setNumbers: write((_value, form, api) => {
    const { usual, longest, programs } = Object.fromEntries(new FormData(form));
    return read({ limits: { numbers: { usual: Number(usual), longest: Number(longest), programs: Number(programs) } } }, api);
  }),
  addName: write((_value, form, api) => read({ limits: { name: String(new FormData(form).get("name")).trim(), on: true } }, api)),
  addWatch: write((_value, form, api) => read({ checks: { watch: { name: String(new FormData(form).get("name")), on: true } } }, api)),
  addSite: write((_value, form, api) => {
    const fields = new FormData(form), use = document.documentElement.dataset.depth === "pro" && fields.get("for") === "search" ? "search" : "pages";
    api.set({ use });
    const name = String(fields.get("name"));
    return read(use === "pages" ? { pages: name, ownYesWeb: false } : { site: { name, on: true, for: use } }, api);
  }),
  /** The same change once more, and AMC also looks at the steps of the last seven days. */
  week: write(async (_value, button, api) => {
    const { change } = api.state.asked;
    button.textContent = "Looking at the last 7 days…";
    api.say("AMC is looking at the last 7 days.");
    const seen = await ask(api, { change, lastWeek: true });
    api.set({ asked: { change, seen } });
    api.show(review(seen, change), { label: "Read what changes", look: "ask" });
  }),
  sign: write(async (_value, form, api) => {
    const { change, seen } = api.state.asked, ticked = new FormData(form).getAll("weaker");
    if (!seen.weaker.every((_, i) => ticked.includes(String(i)))) return api.toast("Confirm each point first.");
    const field = seen.password && form.elements.password;
    try { await ask(api, { change, approve: seen.digest, confirmed: seen.weaker, ...(field && { password: field.value }) }); }
    catch (error) {
      if (!field || error.code !== "PASSWORD_WRONG") throw error;
      field.value = "";
      field.focus();
      return api.toast(error.message);
    }
    api.shut();
    for (const field of document.querySelectorAll(".i-add input[id]")) field.value = ""; // what was signed does not stay in its field
    api.draw({ ...await load(api), message: "AMC signed the change.", which: change.rule || change.looking || change.sentences ? "commands" : change.closed ? "closed" : change.folder ? "folders" : change.reach ? "reach" : change.servers ? "servers" : change.site || change.pages !== undefined ? "sites" : change.checks ? "checks" : change.limits ? change.limits.afterWeb ? "afterWeb" : change.limits.name ? "names" : "limits" : change.keys !== undefined ? "keys" : "" });
  })
};
