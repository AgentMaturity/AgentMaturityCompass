// The same rows and confirmation serve the first review and a later change under House rules.
import { apiNativeRequest } from "../api.js";
import { bookmark, show, shut } from "../look/boxes.js";
import { changeAnswer, changed, firstAnswers, inspectBody, listPath, matchesPaper, nextQuestion, problem } from "./switchOn.js";
import { switchView } from "./switchView.js";

let draft, key, finish, busy = false;
const box = () => document.querySelector("#pop .switch-on");
const panelOpen = () => Boolean(document.querySelector("#pop[open] .switch-on"));
// An answer counts only for the address it was given for, so after a move the box asks again.
const asked = rows => JSON.stringify(rows.map(({ provider, address }) => [provider, address]));
function keep(state) {
  draft = state;
  const { place, step, practice, device, rows } = draft;
  try {
    sessionStorage.setItem(key, JSON.stringify({ place, step, practice, device,
      rows: rows.map(({ provider, address, chosen, where, code, kind, reference, reviewedBy }) =>
        ({ provider, address, chosen, where, code, kind, reference, reviewedBy })) }));
  } catch { /* Memory still holds the answers in this box. */ }
}

function restored(s) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    if (!saved || !["start", "place", "ais", "paper"].includes(saved.step) ||
      asked(saved.rows) !== asked(s.rows)) return s;
    if (s.existing || (!s.editing && saved.place && !s.places.includes(saved.place))) return s;
    return { ...s, step: saved.step, place: s.editing ? s.place : saved.place, practice: s.editing ? s.practice : saved.practice,
      device: s.onDevice && saved.device, rows: s.rows.map((row, i) => {
        const { chosen, where, code, kind, reference, reviewedBy } = saved.rows[i];
        return { ...row, chosen, where, code, kind, reference, reviewedBy };
      }) };
  } catch { return s; }
}

function draw(state, focus) {
  const back = focus && bookmark(focus);
  keep(state);
  show(switchView(draft), { label: "Workspace rules", look: "ask switch-dialog" });
  const panel = box();
  panel.oninput = event => {
    const field = event.target.dataset.switchField;
    if (!field) return;
    const [provider, name] = field.split(":");
    keep(changeAnswer(draft, provider, name, event.target.value));
  };
  panel.onchange = event => {
    const id = event.target.dataset.switchCheck;
    if (!id || busy) return;
    const on = event.target.checked;
    draw(["device", "practice"].includes(id) ? { ...draft, [id]: on } : changeAnswer(draft, id, "chosen", on), event.target);
  };
  back?.()?.focus();
  if (!focus) panel.parentElement.scrollTop = 0;
}

function start(setup, pin, done) {
  key = "amc.switch." + JSON.stringify(pin);
  finish = done;
  const initial = firstAnswers(setup);
  draw(setup.wanted ? initial : restored(initial));
}

async function apply(later = false) {
  if (busy) return;
  busy = true;
  const panel = box();
  for (const control of panel.querySelectorAll("button,input")) control.disabled = true;
  try {
    await finish(draft, later);
    try { sessionStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
    shut();
  } catch (error) {
    if (panel.isConnected) draw({ ...draft, error: error.message || changed });
  } finally { busy = false; }
}

export const switchActs = {
  "switch-pick"(value, button) {
    const [provider, name, ...answer] = value.split(":");
    const s = provider === "place" ? { ...draft, place: value.slice(6) } : changeAnswer(draft, provider, name, answer.join(":"));
    draw({ ...s, error: "" }, button);
  },
  "switch-back"() {
    if (draft.step === "ais" && draft.editing) return shut();
    draw({ ...draft, error: "", step: draft.stage ? "start" : { paper: "ais", ais: "place", place: "start" }[draft.step] });
  },
  "switch-later": () => !draft.strict && apply(true),
  "switch-next"() {
    const error = problem(draft), step = nextQuestion(draft);
    if (error) return draw({ ...draft, error });
    return ["open", "save"].includes(step) ? apply() : draw({ ...draft, step, error: "" });
  }
};

export function changeList(api, saved, again = false) {
  const { allowedAis: stored, me } = api.state;
  if (!stored?.canChange || api.state.readOnly) return;
  const wanted = again ? stored.waiting?.ais : undefined;
  const choices = [...stored.choices, ...(wanted ?? []).filter(a => !stored.choices.some(c => c.provider === a.provider))];
  const clientRequestId = crypto.randomUUID();
  start({ editing: true, stored, choices, wanted, places: [stored.place], vocabulary: stored.vocabulary ?? [] },
    [me.userId, "house", stored.registrySha256, again && stored.waiting?.approvalRequestId], async s => {
      const addresses = Object.fromEntries(s.rows.filter(row => row.chosen && row.address).map(row => [row.provider, row.address]));
      const result = await apiNativeRequest(listPath, { method: "POST", nativeCsrfToken: me.nativeCsrfToken,
        body: { expectedRegistrySha256: stored.registrySha256, ais: inspectBody(s).ais, addresses, clientRequestId } }).catch(async error => {
        // "Open it again" has to show the list as it stands now. Without an answer the sentence stays all the same.
        const allowedAis = error.code === "AI_LIST_CHANGED" && await apiNativeRequest(listPath).catch(() => null);
        if (allowedAis) api.draw({ allowedAis });
        throw error;
      });
      await saved(result?.waiting && result.registrySha256 === stored.registrySha256);
    });
}

export async function startSwitch(ctx, strict, current) {
  const { project, stageRevision, me } = ctx, { projectId, headSeq, planStorage: stored } = project;
  const existing = project.destinationRegistry === "verified", stage = stored?.status === "PROFILE_REQUIRED";
  const count = project.gateRules?.find(r => r.stage === "adapt" && r.gate === "completion")?.second?.required;
  const answer = existing ? null : await apiNativeRequest(listPath + "?project=" + encodeURIComponent(projectId));
  if (!current() || (!existing && answer?.state !== "none")) throw new Error(changed);
  start({ strict, count, existing, stage, stored, choices: answer?.choices ?? [], places: stageRevision?.spec?.profile?.jurisdictions?.value ?? [],
    vocabulary: ctx.options?.catalogTerms?.jurisdictions ?? [], onDevice: ctx.options?.workspace?.onDevice },
  [me.userId, projectId, headSeq, stored?.registrySha256], async (s, later) => {
    if (!current()) throw new Error(changed);
    if (later) {
      const button = document.querySelector('#app [data-a4-action="complete"]');
      if (!button || button.disabled) throw new Error(button?.title || changed);
      button.click();
      return;
    }
    const { guarded, send, uuid } = await import("../a4Send.js");
    const result = await guarded(async () => {
      const post = (suffix, body, head = headSeq) => send({ label: "Review workspace rules",
        path: "/api/v1/a4/projects/" + encodeURIComponent(projectId) + "/stages/adapt/" + suffix,
        body: { ...body, expectedHeadSeq: head, clientRequestId: uuid() } });
      let expectedRegistrySha256 = stored?.registrySha256, expectedHead = headSeq;
      if (!existing || stage) {
        const body = inspectBody(s);
        const review = await post("storage", body);
        if (!matchesPaper(s, review) || !current() || !panelOpen()) throw new Error(changed);
        const confirm = stage ? { action: "stage", confirmProfileUpdate: true } : { action: "prepare", confirmLocalStorage: true };
        const saved = await post("storage", { ...body, ...confirm, reviewDigest: review.reviewDigest });
        expectedRegistrySha256 = saved.registrySha256;
        expectedHead = saved.headSeq ?? saved.seq ?? headSeq;
      }
      const path = "/api/v1/a4/projects/" + encodeURIComponent(projectId);
      const latest = await apiNativeRequest(path), head = latest.project ?? latest;
      const gateId = ctx.readiness.gates.completion.gateId;
      if (!panelOpen() || !expectedRegistrySha256 || head.planStorage?.registrySha256 !== expectedRegistrySha256 ||
        head.gates?.completion?.gateId !== gateId || head.revisionNo !== project.revisionNo || head.headSeq !== expectedHead) throw new Error(changed);
      await post("effects/a4.adapt.activate_plan/open", { gateId, expectedRegistrySha256 }, head.headSeq);
      return true;
    });
    if (!result) throw new Error("AMC is saving another answer. Try again in a moment.");
    document.querySelector("#app [data-switch-refresh]")?.click();
  });
}
