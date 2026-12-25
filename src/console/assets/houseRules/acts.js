import { apiGet, apiNativeRequest, apiPost } from "../api.js";

import { changeList, switchActs } from "../make/switchBox.js";
import { allowSmall, endSmall, readSmallChanges } from "../approvals/smallChanges.js";
import { listPath } from "../make/switchOn.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { clock, owner } from "../self/facts.js";
import { actions, editor, review } from "../self/policy.js";
import { close } from "../self/parts.js";
import { answerOwnYes } from "../aiRules/ownYes.js";
import { issue, houseRules, stillHere, workspace } from "../self/reads.js";
import { previewKind, signKind } from "./kinds.js";
import { takeLarger } from "./larger.js";
import { addSignatures, previewSignatures } from "./signatures.js";
import { change, limits, number, rules, validDiff } from "./facts.js";


const compare = (id, agentId = "default") => apiPost(`/policy-packs/${encodeURIComponent(id)}/diff`, { agentId })
  .then(result => result.diff);
const changed = "It changed while you were reading. Open it again.";

export async function load({ me }) {
  const [house, file, settings, allowedAis, small] = await Promise.all([
    houseRules(), owner(me) ? apiGet("/budgets?agentId=default").catch(() => null) : null, workspace(), apiNativeRequest(listPath).catch(() => null), readSmallChanges()
  ]);
  const digest = house?.limits?.state === "signed" && file?.digest && file.digest === house.limits.digest ? file.digest : null;
  return { me, house, digest, allowedAis, small, config: digest ? file.config : null, readOnly: Boolean(settings?.readOnly || settings?.denied),
    problem: settings?.denied ? "AMC cannot check your access. Open this page again." : "",
    open: "", undo: null, draft: null, message: "", review: null, at: Date.now() };
}

async function save(api, key, value, back) {
  const { config: original, digest: expectedDigest, house } = api.state;
  if (!expectedDigest || !original || house?.limits?.digest !== expectedDigest) return;
  const before = limits(original)[key];
  if (before === value) return api.draw({ open: "" });
  const config = change(original, key, value);
  api.set({ draft: value, open: key });
  let digest;
  try {
    ({ digest } = await apiPost("/budgets/apply", { config, expectedDigest }));
  } catch (error) {
    if (error.status !== 409) throw error;
  }
  if (!digest) return api.draw({ digest: null, message: changed, undo: null });
  const everyAgent = { ...house.limits.everyAgent };
  if (key === "asks") everyAgent.questionsPerDay = value;
  else if (key === "tokens") everyAgent.tokensPerDay = value;
  else everyAgent.actionsPerDay = config.budgets.perAgent.default.daily.maxToolExecutes;
  const updated = { ...house, limits: { ...house.limits, everyAgent, digest, largerNumbers: null } };
  if (house.ruleSet) {
    const latest = await houseRules();
    updated.ruleSet = latest?.ruleSet ?? null;
  }
  api.draw({ config, digest, house: updated, open: "", draft: null,
    message: back ? `It is ${number(value)} again.` : `${rules[key].title} changed from ${number(before)} to ${number(value)} at ${clock(Date.now())}.`,
    undo: back ? null : { key, value: before } });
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

const write = action => async (value, control, api) => {
  if (api.state.signedOut || api.state.busy || api.state.readOnly || !owner(api.me)) return;
  api.set({ busy: true });
  try {
    if (await stillHere(api) && control?.isConnected !== false) await action(value, api, control);
  } catch (error) {
    if (api.state.signedOut) return;
    if (error.code === "APPROVAL_FLOOR" || (action === previewRule && error.status === 400))
      return api.toast(error.message, { stay: true });
    api.shut();
    const message = error.code === "SAVE_INCOMPLETE" ? error.message :
      error.code === "RULES_CHANGED" || error.code === "AI_LIST_CHANGED" ? changed :
      ["AI_REVIEW_OPEN", "AI_REVIEW_REQUIRED", "NOTHING_TO_CHANGE", "NO_SWITCH_HERE", "RULES_NOT_TRUSTED", "SWITCH_STOPPED"].includes(error.code) ? error.message :
      error.status === 400 ? "This number does not work here." :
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

const edit = (api, body) => apiNativeRequest("/api/v1/policy/approval/edit", {
  method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body
});

async function previewRule(key, api, form) {
  const fields = new FormData(form);
  const request = { actionClass: key, requiredApprovals: Number(fields.get("votes")), ttlMinutes: Number(fields.get("minutes")),
    rolesAllowed: fields.getAll("roles"), requireDistinctUsers: form.elements.distinct.checked, expectedDigest: api.state.house.approvals.digest };
  if (!request.rolesAllowed.length) return api.toast("Choose who may say yes.");
  const result = await edit(api, request);
  if (!form.isConnected) return;
  if (result.applied !== false || !result.previewDigest || result.actionClass !== key || result.expectedDigest !== request.expectedDigest)
    return api.toast(changed, { stay: true });
  api.set({ review: { request, result } });
  api.show(review(result), { label: "Review this change", look: "ask" });
}

async function saveRule(_, api, form) {
  const { request, result } = api.state.review;
  const agreed = new FormData(form).getAll("weaker");
  if (!result.weaker.every((_, i) => agreed.includes(String(i)))) return api.toast("Confirm each warning first.");
  api.set({ review: null });
  const response = await edit(api, { ...request, confirmDigest: result.previewDigest,
    ...(result.weaker.length ? { confirmWeaker: true } : {}) });
  api.shut();
  api.draw({ ...await load(api), message: response.applied ? "AMC saved the approval rule." : changed });
}

async function savedList(api, pending) {
  api.draw({ ...await load(api), message: pending ? "AMC asked for approval. The present list stays." :
    "The list of AIs has changed for every agent." });
}

export const acts = {
  ownYes: write(async (value, api) => {
    const message = await answerOwnYes(value, api);
    api.draw({ ...await load(api), message });
  }),
  ...switchActs,
  "change-ais": (_value, _button, api) => changeList(api, pending => savedList(api, pending)),
  "ask-ais": (_value, _button, api) => changeList(api, pending => savedList(api, pending), true),
  "use-ais": write(async (approvalRequestId, api) => {
    const list = api.state.allowedAis;
    if (!list?.canChange || list.waiting?.status !== "QUORUM_MET" || list.waiting.approvalRequestId !== approvalRequestId) return;
    await apiNativeRequest(listPath, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken,
      body: { approvalRequestId, expectedRegistrySha256: list.registrySha256, clientRequestId: crypto.randomUUID() } });
    await savedList(api, false);
  }),
  editRule(key, _, api) {
    if (!owner(api.me) || api.state.readOnly || api.state.busy) return;
    api.set({ review: null });
    api.show(editor(key, api.state.house.approvals.kinds[key]), { label: actions[key], look: "ask" });
  },
  previewRule: write(previewRule),
  saveRule: write(saveRule),
  previewKind: write(previewKind),
  signKind: write(async (_, api) => { const message = await signKind(api); if (message) api.draw({ ...await load(api), message }); }),
  previewSignatures: write((_, api, form) => previewSignatures(api, form)),
  addSignatures: write(async (_, api, form) => { const message = await addSignatures(api, form); if (message) api.draw({ ...await load(api), message }); }),
  allowSmall: write(async (_, api, form) => { const message = await allowSmall(form); if (message) api.draw({ ...await load(api), message }); }),
  endSmall: write(async (id, api) => { const message = await endSmall(id); api.draw({ ...await load(api), message }); }),
  async pill(key, _, api) {
    if (api.state.busy) return;
    const open = api.state.open === key ? "" : key;
    if (api.state.draft != null) return api.draw(await load(api));
    api.draw({ open });
    document.querySelector(`.y-pill[data-val="${key}"]`)?.focus({ preventScroll: true });
    if (open) api.say(rules[key]?.question ?? "Start again from another rule set?");
    if (open === "sets" && !api.state.packs) {
      const packs = await apiGet("/policy-packs/list").then(v => v.packs, () => null);
      api.draw({ packs });
    }
  },
  limit: write((value, api) => save(api, api.state.open, Number(value), false)),
  customLimit: write((_, api, form) => save(api, api.state.open, Number(new FormData(form).get("number")), false)),
  larger: write(async (_, api) => {
    const message = await takeLarger(api.state) ? "AMC uses the larger numbers now." : changed;
    api.draw({ ...await load(api), message });
  }),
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
