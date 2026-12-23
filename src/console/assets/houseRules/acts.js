import { apiGet, apiNativeRequest, apiPost } from "../api.js";
import { readApi } from "../hpKit.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { clock, owner, time } from "../self/facts.js";
import { close } from "../self/parts.js";
import { issue, policy, stillHere, workspace } from "../self/reads.js";
import { change, history, limits, permitted, rules, summarize, validDiff } from "./facts.js";

const budgets = () => apiGet("/budgets?agentId=default").then(result => result.config);
const compare = (id, agentId = "default") => apiPost(`/policy-packs/${encodeURIComponent(id)}/diff`, { agentId })
  .then(result => result.diff);
const changed = "It changed while you were reading. Open it again.";

export async function load({ me }) {
  const [config, tools, report, settings] = await Promise.all([
    permitted(me) ? budgets().catch(() => null) : null, readApi("/api/v1/tools/list").catch(() => null),
    policy(), workspace()
  ]);
  return { me, config, tools, policy: report, readOnly: Boolean(settings?.readOnly || settings?.denied),
    problem: settings?.denied ? "AMC cannot check your access. Open this page again." : "", history: undefined,
    open: "", undo: null, message: "", at: Date.now() };
}

export async function lastSet() {
  const response = await apiGet("/transparency/tail?n=100").catch(() => null);
  if (!Array.isArray(response?.entries)) return "AMC cannot read the last rule set now.";
  const entry = history(response.entries);
  if (!entry) return "AMC finds no rule set in its last 100 seals.";
  const id = entry.artifact.id;
  const diff = await compare(id, entry.agentId).catch(() => null);
  return `Last rule set for ${entry.agentId} — ${id}${time(entry.ts) ? ` on ${time(entry.ts)}` : ""}. ${summarize(diff)}`;
}

async function save(api, key, value, back) {
  const original = api.state.config;
  const fresh = await budgets();
  if (JSON.stringify(original) !== JSON.stringify(fresh)) {
    return api.draw({ config: fresh, message: changed, open: "", undo: null });
  }
  const before = limits(fresh)[key];
  if (before === value) return api.draw({ open: "" });
  const config = change(fresh, key, value);
  const at = clock(Date.now());
  await apiPost("/budgets/apply", { config });
  const saved = await budgets();
  const current = limits(saved)[key];
  const same = current === value;
  api.draw({ config: saved, open: "", history: undefined,
    message: !same ? changed : back ? `It is ${value} again.` : `${rules[key].title} changed from ${before} to ${value} at ${at}.`,
    undo: same && !back ? { key, value: before } : null });
}

async function preview(id, _, api) {
  const item = api.state.packs.find(row => row.id === id);
  if (!item) return;
  const diff = await compare(id);
  if (!validDiff(diff) || diff.packId !== id) return api.toast("AMC cannot compare this set with the files now.");
  api.set({ preview: { id, diff } });
  const changedFiles = diff.files.filter(file => file.changed);
  api.ask(`Use ${item.name}?`, html`${item.description} This replaces limits, tools (including your own), warnings, action and approval rules.
    Agents lose their own limits. The default agent’s gate rules and target levels are replaced. There is no undo.`,
    html`<section><h3>What would change</h3><ul>${changedFiles.map(file => html`<li>${file.path.split(/[\\/]/).pop()}</li>`)}</ul>
    ${!changedFiles.length && html`<p>No file differences found.</p>`}
    ${diff.targetDiff?.filter(row => row.delta).map(row => html`<p>${row.questionId} — ${row.before} to ${row.after}</p>`)}</section>
    ${owner(api.me) && !api.state.readOnly && btn("Use it", { act: "apply", val: id })}${close("Keep the rules I have")}`);
}

const write = action => async (value, _, api) => {
  if (api.state.signedOut || api.state.busy || api.state.readOnly || !owner(api.me)) return;
  api.set({ busy: true });
  try {
    if (await stillHere(api)) await action(value, api);
  } catch (error) {
    api.shut();
    if (api.state.signedOut) return;
    const message = error.status === 400 ? "This number does not work here." :
      action === apply && (!error.status || error.status >= 500) ? "AMC may have changed part of the rules. Check the files before trying again." :
      error.code === "APPROVAL_SETUP_CONFLICT" ? "There are approval rules already." : issue(error);
    api.draw({ ...await load(api), message });
  } finally {
    api.set({ busy: false });
  }
};

async function apply(id, api) {
  const preview = api.state.preview;
  if (preview?.id !== id) return;
  api.shut();
  api.set({ preview: null });
  if (JSON.stringify(preview.diff) !== JSON.stringify(await compare(id))) return api.draw({ ...await load(api), message: changed });
  await apiPost(`/policy-packs/${encodeURIComponent(id)}/apply`, { agentId: "default" });
  api.draw({ ...await load(api), message: `Rule set changed at ${clock(Date.now())}.` });
}

export const acts = {
  async pill(key, _, api) {
    if (api.state.busy) return;
    const open = api.state.open === key ? "" : key;
    api.draw({ open });
    document.querySelector(`.y-pill[data-val="${key}"]`)?.focus({ preventScroll: true });
    if (open) api.say(rules[key]?.question ?? "Start again from another rule set?");
    if (open === "sets" && !api.state.packs) {
      const packs = await apiGet("/policy-packs/list").then(v => v.packs, () => null);
      api.draw({ packs });
    }
  },
  limit: write((value, api) => save(api, api.state.open, Number(value), false)),
  undo: write((_, api) => save(api, api.state.undo.key, api.state.undo.value, true)),
  compare: preview,
  apply: write(apply),
  setup(_, button, api) {
    api.ask("Set up approval rules?", "AMC will write and sign its starting approval rules for this workspace.",
      html`${btn("Set up the rules", { act: "init" })}${close("Not now")}`);
  },
  init: write(async (_, api) => {
    await apiNativeRequest("/api/v1/policy/approval/init", { method: "POST", body: {}, nativeCsrfToken: api.me.nativeCsrfToken });
    api.shut();
    api.draw({ ...await load(api), message: "AMC set up the approval rules." });
  })
};
