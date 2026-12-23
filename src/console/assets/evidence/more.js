// "Look closer at one agent", for Pro: the sessions of an agent and the smaller lists that AMC builds from its records.
// Each group asks its own address, and only when a person opens it.
import { apiDownload, apiGet, apiPost } from "../api.js";
import { fill, html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { facts, table } from "../look/parts/facts.js";
import { renderNeutralImportReview } from "../neutralImportReview.js";
import { plainCode, plainErrorText } from "../plainError.js";
import { clock, count, day } from "./words.js";

/** A day and a time. Some lists send a number, some a text, and 0 means that nobody knows. */
function moment(sent) {
  const at = typeof sent === "string" ? Date.parse(sent) : sent;
  return at > 0 ? `${day(at)}, ${clock(at)}` : "Not known";
}
const code = (value) => (value === undefined || value === null || value === "" ? "Not known" : plainCode(value));
const id = (value) => html`<code>${value ?? "Not known"}</code>`;
const some = (value) => (Array.isArray(value) ? value : []);
/** What the server stores, as it is, for a person who wants every field. */
const raw = (value, title = "As AMC stores it") => html`<details class="e-raw"><summary>${title}</summary><pre>${JSON.stringify(value, null, 2)}</pre></details>`;
const payload = (answer) => (answer?.ok === true && Object.hasOwn(answer, "data") ? answer.data : answer);

const EVIDENCE = "/api/v1/evidence";
const RESOURCES = "/api/v1/enforce/resources";
const MEMORY = "/api/v1/memory/reasoning";
const of = (path, limit = 8) => (agent) => `${path}?agentId=${encodeURIComponent(agent)}&limit=${limit}`;
/** A list with a button that opens the whole row: `one` is the address of a row, `key` its id. */
const listed = (group) => ({ ...group, draw: (data) => {
  const list = some(data[group.rows]);
  if (!list.length) return html`<p class="soft">Nothing yet.</p>`;
  return html`${table(group.one ? [...group.heads, "All fields"] : group.heads, list.map((item) => [...group.cells(item),
    group.one && btn("Show", { act: "row", val: group.one + encodeURIComponent(item[group.key]), quiet: true })].filter(Boolean)), group.title)}<div data-row></div>`;
} });

const may = (roles, needed) => needed.some((role) => roles.includes(role));
const WORK = ["OWNER", "OPERATOR"];
const EXPORT = ["AUDITOR", "OWNER"];

/* ---- the sessions of an agent ---- */

const OUTCOMES = { OK: "done", DENIED: "refused, it did not run", ERROR: "failed", CANCELLED: "cancelled", TOOL_OUTCOME_UNKNOWN: "may have run" };
const action = (item) => html`<li><strong>${item.tool}</strong> ${item.simulated === true ? "simulated, nothing real happened" : OUTCOMES[item.outcome] ?? "no result recorded"}${
  item.approvedBy && `, ${item.approvedBy} said yes`} <span class="soft">${moment(item.at)}</span></li>`;
const refusals = (session) => some(session.hooks).filter((hook) => hook.event === "PermissionRequest" && hook.decision === "deny").length;

function session(item, roles) {
  if (item.unreadable) return html`<li class="e-session"><p><strong>This session cannot be read.</strong> ${item.unreadable.reason}</p><p>${id(item.sessionId)}</p></li>`;
  return html`<li class="e-session"><p><strong>${moment(item.startedAt)}</strong> <span class="soft">${item.sealed ? "Closed and sealed" : "Still open"}. ${
    count(Number(item.turns) || 0, "question")}, ${count(some(item.actions).length + (item.moreActions || 0), "action")}.</span></p>
    ${refusals(item) > 0 && html`<p>Hooks refused ${count(refusals(item), "request")} for permission.</p>`}
    ${some(item.actions).length > 0 && html`<ul class="points">${item.actions.map(action)}</ul>`}
    ${item.moreActions > 0 && html`<p class="soft">${count(item.moreActions, "earlier action")} stand in the saved file.</p>`}
    ${some(item.hooks).length > 0 && raw(item.hooks, `Hooks that ran (${item.hooks.length}${item.moreHooks ? "+" : ""})`)}
    ${may(roles, EXPORT) && html`<div class="actions">${btn("Save for an auditor", { act: "session", val: `${item.sessionId}/export?format=json` })}
      ${btn("Save as a page to read", { act: "session", val: `${item.sessionId}/export?format=html`, quiet: true })}</div>`}</li>`;
}

const sessions = {
  id: "sessions", title: "Agent sessions", path: of(`${EVIDENCE}/sessions`, 10),
  draw: (data, { roles }) => html`<p class="soft">Every chat or run of this agent, with what it did and who said yes.${
    may(roles, EXPORT) ? "" : " Only an auditor or an owner can save a session."}</p>
    ${some(data.sessions).length ? html`<ul class="e-sessions">${data.sessions.map((item) => session(item, roles))}</ul>` : html`<p>No sessions yet.</p>`}
    ${data.total > some(data.sessions).length && html`<p class="soft">${count(data.total - data.sessions.length, "older session")} not shown.</p>`}`
};

/* ---- the files of an agent that AMC guards ---- */

const guarded = {
  id: "files", title: "The files that AMC guards", path: (agent) => `${RESOURCES}/status?agentId=${encodeURIComponent(agent)}`,
  draw: (data, { roles }) => html`${facts([["State", code(data.state ?? "NOT_INITIALIZED")], ["In use", id(data.active?.manifestId)],
    ["Before it", id(data.previous?.manifestId)], ["Files that changed", data.pendingDiff ? String(some(data.pendingDiff.changed).length) : "Not known"]])}
    <div class="actions">${btn("Check the seal", { act: "guard", val: "verify" })}${btn("Check the rules", { act: "guard", val: "validate" })}
    ${btn("Show the history", { act: "guard", val: "history" })}${btn("What AMC can do here", { act: "guard", val: "contract" })}
    ${may(roles, ["OWNER"]) && html`${btn("Take a snapshot", { act: "guard", val: "snapshot" })}${btn("Preview the change", { act: "guard", val: "preview" })}
      ${btn("Preview going back", { act: "guard", val: "restore" })}${data.state === "DRIFTED" && btn("Use the changed files", { act: "activate" })}
      ${data.rollbackTarget?.manifestId && btn("Go back to the version before", { act: "rollback" })}`}</div><div data-row></div>${raw(data)}`
};

/* ---- all groups ---- */

const imports = listed({ id: "imports", title: "Records brought in from other tools", path: () => "/api/v1/imports?limit=6", rows: "imports",
  heads: ["Import", "Agent", "Kinds", "Parts taken out"],
  cells: (item) => [id(item.importId), item.agentId ?? "Not known", some(item.plan?.categories).join(", ") || "Not known", item.plan ? String(item.plan.redactionCount ?? "Not known") : "Not known"] });

const lessons = listed({ id: "lessons", title: "Lessons that the agent keeps", path: (agent) => `${of(MEMORY)(agent)}&consumer=studio`, rows: "items",
  key: "memoryId", one: `${MEMORY}/`, heads: ["Lesson", "Kind", "How sure", "Ends"],
  cells: (item) => [id(item.memoryId), code(item.lessonType), Number.isFinite(item.confidence) ? item.confidence.toFixed(2) : "Not known", moment(item.expiresAt)] });

export const GROUPS = [
  sessions,
  listed({ id: "runs", title: "Score runs", path: of("/api/v1/lifecycle/runs"), rows: "runs", heads: ["Run", "Made"],
    cells: (item) => [id(item.runId ?? item.lifecycleRunId), moment(item.createdAt)] }),
  { id: "latest", title: "The newest score, part by part", path: (agent) => `/api/v1/lifecycle/latest?agentId=${encodeURIComponent(agent)}&redacted=true`,
    draw: ({ run }) => (run ? html`${facts(Object.entries(run.surfaces ?? {}).map(([part, item]) => [part, code(item?.status)]))}${raw(run)}` : html`<p class="soft">Nothing yet.</p>`) },
  listed({ id: "episodes", title: "Episodes", path: of(`${EVIDENCE}/episodes`), rows: "episodes", key: "episodeId", one: `${EVIDENCE}/episodes/`,
    heads: ["Episode", "Run", "Source", "Made"], cells: (item) => [id(item.episodeId), id(item.runId), code(item.source), moment(item.createdAt)] }),
  listed({ id: "decisions", title: "Decisions", path: of(`${EVIDENCE}/decisions`), rows: "receipts", key: "receiptId", one: `${EVIDENCE}/decisions/`,
    heads: ["Decision", "Run", "What", "When"], cells: (item) => [id(item.receiptId), id(item.runId), code(item.decision), moment(item.decidedAt ?? item.createdAt)] }),
  listed({ id: "watching", title: "How decisions came about", path: of(`${EVIDENCE}/observability`), rows: "records", key: "observabilityId", one: `${EVIDENCE}/observability/`,
    heads: ["Record", "Run", "Decisions seen", "Made"], cells: (item) => [id(item.observabilityId), id(item.runId),
      item.summary ? `${item.summary.observedDecisionCount ?? "?"} of ${item.summary.decisionCount ?? "?"}` : "Not known", moment(item.createdAt)] }),
  listed({ id: "indexes", title: "Lists of failures", path: of(`${EVIDENCE}/trace-indexes`), rows: "indexes", key: "indexId", one: `${EVIDENCE}/trace-indexes/`,
    heads: ["List", "Entries", "Groups", "Most often"], cells: (item) => [id(item.indexId), item.summary?.entryCount ?? "Not known", item.summary?.clusterCount ?? "Not known", code(item.summary?.topFailureClass)] }),
  listed({ id: "failures", title: "Failures that come again", path: of(`${EVIDENCE}/failure-clusters`), rows: "clusters",
    heads: ["Kind", "How often", "Cost in the score", "Example"], cells: (item) => [code(item.failureClass), item.count ?? "Not known", item.scoreImpact ?? "Not known", item.sampleSnippet ?? ""] }),
  { id: "causes", title: "Why things failed", path: of("/api/v1/fixer/rca", 4), draw: ({ reports }, { roles }) => html`${some(reports).length
    ? html`${facts([["Newest report", id(reports[0].reportId)], ["Causes", some(reports[0].rootCauses).length], ["Tests against them", some(reports[0].regressionTests).length]])}${raw(reports)}`
    : html`<p class="soft">Nothing yet.</p>`}${may(roles, WORK) && html`<div class="actions">${btn("Look for the causes", { act: "causes" })}</div>`}<div data-row></div>` },
  listed({ id: "findings", title: "Findings", path: of(`${EVIDENCE}/finding-proofs`, 12), rows: "proofs", key: "proofId", one: `${EVIDENCE}/finding-proofs/`,
    heads: ["Finding", "Run", "Part", "State"], cells: (item) => [id(item.proofId), id(item.runId), code(item.surface), code(item.status)] }),
  listed({ id: "changes", title: "Receipts of changes", path: of(`${EVIDENCE}/lifecycle-receipts`, 12), rows: "receipts", key: "receiptId", one: `${EVIDENCE}/lifecycle-receipts/`,
    heads: ["Receipt", "Run", "Kind", "State"], cells: (item) => [id(item.receiptId), id(item.runId ?? item.lifecycleRunId), code(item.receiptType), code(item.status)] }),
  { ...lessons, draw: (data, { roles }) => html`${lessons.draw(data)}${may(roles, WORK)
    && html`<div class="actions">${btn("Keep a lesson from the newest episode", { act: "lesson" })}</div>`}` },
  guarded,
  { ...imports, draw: (data, { roles }) => html`${imports.draw(data)}${may(roles, WORK) && html`<form class="e-pick" data-act="review"><label class="labelled"><span>A folder or a file on the computer where AMC runs</span>
    <input id="e-import" autocomplete="off" spellcheck="false"></label><button class="btn">Look at it first</button></form>
    <p class="soft">What another tool says stays its own word. AMC does not check it.</p><div data-row></div>`}` },
  listed({ id: "models", title: "Models compared", path: of("/api/v1/strategy/runs", 6), rows: "runs", heads: ["Run", "Best choice", "Change of route", "Why"],
    cells: (item) => [id(item.strategyRunId), item.recommendedStrategyId ?? "Not known", code(item.routeChange?.status), item.tradeoffSummary ?? ""] }),
  { id: "signatures", title: "What the signatures of this agent cover", path: (agent) => `/api/v1/console/esign?agentId=${encodeURIComponent(agent)}`,
    draw: (data) => html`<p class="soft">A signature shows who signed a record and that it did not change. It does not show that the record is true.</p>${
      facts([["State", code(data.status)], ["Signed records", String(data.total ?? "Not known")]])}${some(data.notices).map((text) => html`<p>${typeof text === "string" ? text : text?.message}</p>`)}${raw(data)}` }
];

const inside = (part) => part.querySelector("[data-group]");
export async function openGroup(part, api) {
  const { look } = api.state;
  const group = GROUPS.find((item) => `g-${item.id}` === part.id);
  try {
    const data = payload(await apiGet(group.path(look)));
    if (api.state.look === look) fill(inside(part), group.draw(data ?? {}, api.state));
  } catch (error) {
    if (error.status !== 401) fill(inside(part), html`<p role="alert">${plainErrorText(error)}</p>${btn("Try again", { act: "group", val: part.id })}`);
  }
}

/* ---- what a press does ---- */

const near = (button) => button.closest(".group").querySelector("[data-row]");
const told = (button, value, words = "This is the answer of AMC.") => {
  const place = near(button);
  fill(place, html`<div role="status"><p>${words}</p></div>${raw(value)}`);
  place.querySelector("details").open = true;
};
const reload = (button, api) => openGroup(button.closest(".group"), api);
const agentQuery = (api) => `agentId=${encodeURIComponent(api.state.look)}`;
const first = async (path, key) => some(payload(await apiGet(path))[key])[0];

const GUARD = {
  verify: (agent) => apiGet(`${RESOURCES}/verify?agentId=${encodeURIComponent(agent)}`),
  validate: (agent) => apiGet(`${RESOURCES}/validate?agentId=${encodeURIComponent(agent)}`),
  history: (agent) => apiGet(`${RESOURCES}/history?agentId=${encodeURIComponent(agent)}`),
  contract: () => apiGet(`${RESOURCES}/contract`),
  snapshot: (agentId) => apiPost(`${RESOURCES}/snapshot`, { agentId }),
  preview: (agentId) => apiPost(`${RESOURCES}/apply`, { agentId, dryRun: true }),
  restore: (agentId) => apiPost(`${RESOURCES}/restore`, { agentId, apply: false })
};

/** The import that a person has read: its path and the fingerprint of exactly what AMC showed. Another path empties it. */
let reviewed = null;

function showImport(button, plan, applied) {
  const place = near(button);
  const digest = plan?.normalization?.semanticDigest;
  const ready = !applied && plan?.status === "ready" && /^[a-f0-9]{64}$/.test(digest ?? "");
  fill(place, html`<div data-review></div>${ready && html`<div class="actions">${btn("Bring it in", { act: "import" })}</div>`}`);
  place.querySelector("[data-review]").innerHTML = renderNeutralImportReview(plan, { applied });
  return ready ? digest : null;
}

export const moreActs = {
  group: (part, _, api) => openGroup(document.getElementById(part), api),
  async row(path, button, api) {
    told(button, payload(await apiGet(`${path}?${agentQuery(api)}`)), "Every field of this one.");
  },
  async session(path, _, api) {
    api.toast(`Saved ${await apiDownload(`${EVIDENCE}/sessions/${path}`)}. An auditor can check the .json file with amc-verify, without AMC.`, { stay: true });
  },
  async guard(what, button, api) {
    told(button, payload(await GUARD[what](api.state.look)));
  },
  async activate(_, button, api) {
    const target = payload(await GUARD.preview(api.state.look))?.proposal?.currentManifestId;
    if (!target) return api.toast("AMC found no checked version to use.", { stay: true });
    api.ask("Use the changed files?", `AMC then guards version ${target}.`, btn("Use them", { act: "activate-now", val: target, go: true }));
  },
  async "activate-now"(target, _, api) {
    await apiPost(`${RESOURCES}/apply`, { agentId: api.state.look, dryRun: false, confirmManifestId: target });
    api.shut();
    api.toast(`AMC now guards version ${target}.`);
    await openGroup(document.getElementById("g-files"), api);
  },
  async rollback(_, __, api) {
    const target = payload(await apiGet(guarded.path(api.state.look)))?.rollbackTarget;
    if (!target?.manifestId || !target.ref) return api.toast("AMC found no checked version to go back to.", { stay: true });
    api.set({ target });
    api.ask("Go back to the version before?", `AMC puts back the files of version ${target.manifestId}.`, btn("Go back to it", { act: "rollback-now", go: true }));
  },
  async "rollback-now"(_, __, api) {
    const { target, look } = api.state;
    await apiPost(`${RESOURCES}/rollback`, { agentId: look, manifestPath: target.ref, apply: true, confirmManifestId: target.manifestId });
    api.shut();
    api.toast(`AMC went back to version ${target.manifestId}.`);
    await openGroup(document.getElementById("g-files"), api);
  },
  async causes(_, button, api) {
    const agent = api.state.look;
    const run = (await first(of(`${EVIDENCE}/trace-indexes`)(agent), "indexes"))?.runId ?? (await first(of("/api/v1/lifecycle/runs")(agent), "runs"))?.runId;
    if (!run) return api.toast("Run a score first. AMC looks for the causes in its results.", { stay: true });
    await apiPost("/api/v1/fixer/rca", { agentId: agent, selector: run });
    await reload(button, api);
    api.toast("The report is here.");
  },
  async lesson(_, button, api) {
    const newest = await first(of(`${EVIDENCE}/episodes`)(api.state.look), "episodes");
    if (!newest) return api.toast("There is no episode yet. Run a score first.", { stay: true });
    await apiPost(`${MEMORY}/writeback`, { agentId: api.state.look, episodeSelector: newest.episodeId ?? newest.runId });
    await reload(button, api);
    api.toast("AMC kept the lesson.");
  },
  async review(_, form, api) {
    const inputPath = form.querySelector("input").value.trim();
    if (!inputPath) return api.toast("Write the path first.");
    reviewed = null;
    const { plan } = payload(await apiPost("/api/v1/imports/dry-run", { inputPath, agentId: api.state.look }));
    const digest = showImport(form, plan, false);
    reviewed = digest && { inputPath, digest, agentId: api.state.look };
    api.say(digest ? "AMC looked at it and saved nothing." : "This cannot be brought in. The reasons stand below the field.");
  },
  async import(_, button, api) {
    const field = document.getElementById("e-import");
    if (!reviewed || field.value.trim() !== reviewed.inputPath || api.state.look !== reviewed.agentId) return api.toast("The path changed. Look at it again first.", { stay: true });
    const { inputPath, agentId, digest } = reviewed;
    reviewed = null;
    const answer = payload(await apiPost("/api/v1/imports", { inputPath, agentId, expectedSemanticDigest: digest }));
    showImport(button, answer.plan, answer.applied === true);
    api.toast("AMC saved it as the word of another tool.");
  }
};
