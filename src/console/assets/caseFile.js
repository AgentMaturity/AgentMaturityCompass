// Read a draft, vote on that exact copy, or open a sealed file.
import { apiDownload, apiGet, apiPost } from "./api.js";
import { digest, rowFacts, safeId } from "./approvals/facts.js";
import { workspaceStop } from "./home/facts.js";
import { askAgents, askNames } from "./evidence/ask.js";
import { askedFile, fileSheet, missingFile, newFile, reading, savedFile, sheet } from "./caseFile/view.js";
import { PAPERS, READERS, choose, optional, refusal, selection, sequence, timeLeft } from "./caseFile/words.js";
import { fill, html } from "./look/html.js";
import { start } from "./look/frame.js";
import { workspaceName } from "./look/places.js";

const params = new URLSearchParams(location.search);
const binderPath = id => `/audit/binders/${encodeURIComponent(id)}`;
const requestPath = id => `/approvals/requests/${encodeURIComponent(id)}`;
const perhaps = path => apiGet(path).catch(() => ({}));
const clear = { error: "", privateParts: [], warning: "", expired: false, read: false, opened: [] };
const waiting = async () => (await perhaps("/api/v1/console/waiting")).data?.items ?? [];

async function checkFile(id) {
  try {
    return await apiGet(binderPath(id) + "/verify");
  } catch (error) {
    if (error.status === 422 && error.data) return error.data;
    throw error;
  }
}

async function loadFile(id) {
  const { exports, unreadable } = await apiGet("/audit/binders");
  const matches = exports?.filter(row => row.binderId === id) ?? [];
  if (matches.length > 1) throw Object.assign(new Error(), { code: "BINDER_DUPLICATE", status: 409 });
  const [file] = matches;
  if (!file) return { missing: true, damaged: unreadable?.length ?? 0 };
  const [verify, names] = await Promise.all([checkFile(id).catch(error => {
    if (error.status === 404) return null;
    throw error;
  }), file.scopeType === "AGENT" ? askAgents().then(({ named }) => askNames([file.scopeId], named), () => ({})) : {}]);
  if (!verify) return { missing: true };
  if (verify.fileSha256 && verify.fileSha256 !== file.sha256) throw Object.assign(new Error(), { code: "BINDER_CHANGED", status: 409 });
  return { file, verify, names };
}

async function loadNew(owner) {
  if (!owner) return { agents: [], form: choose([], null) };
  const { ids, named } = await askAgents();
  const [names, vault, options] = await Promise.all([askNames(ids, named), perhaps("/api/v1/vault/status"), perhaps("/api/v1/a4/options")]);
  return { names, agents: ids.map(id => ({ id, name: names[id] })), form: choose(ids, params.get("agent")),
    locked: vault.data?.unlocked === false, readOnly: options.data?.workspace?.readOnly === true };
}

function reviewState(preview) {
  if (!digest(preview.digest) || !preview.reviewId || !preview.binder?.sections || !Number.isFinite(preview.expiresTs)
    || !preview.papers?.some(p => p.kind === "missing" && p.state === "included") || !preview.files?.length
    || preview.selection?.externalShare !== preview.externalShare) throw Object.assign(new Error(), { code: "BINDER_CHANGED", status: 409 });
  return { ...clear, preview, warning: timeLeft(preview.expiresTs), expired: preview.expiresTs <= Date.now() };
}

async function question(id, me) {
  if (!safeId(id)) throw Object.assign(new Error(), { status: 404 });
  const record = await apiGet(requestPath(id) + "/view");
  const { request, decisions, requestBindingDigestSha256: binding } = record;
  const asked = { id, status: record.status, decisions, quorum: record.quorum };
  const plain = { ...clear, preview: null, asked };
  if (request?.approvalRequestId !== id || request.toolName !== "audit.binder.export" ||
    ![record.requestIntegrity, record.chainIntegrity, record.contextIntegrity].every(check => check?.valid === true)) {
    return { ...plain, asked: { id, status: "UNKNOWN" }, error: "AMC cannot check this request. Open the question in Approvals." };
  }
  if (record.status !== "PENDING" || [me.userId, me.username].includes(request.initiator) || !me.nativeCsrfToken
    || !request.rolesAllowed?.some(role => me.roles.includes(role)) || decisions.some(d => (d.userId === me.userId || d.username === me.username) && d.decision === "APPROVE_EXECUTE")) return plain;
  if (request.esignRequirement?.decisions?.length) return { ...plain, error: "Open the question in Approvals to sign your answer." };
  try {
    const [copy, stop] = await Promise.all([apiGet(`/audit/binder/reviews/${encodeURIComponent(id)}`), perhaps("/api/v1/runtime/kill-switch")]);
    if (!copy.externalShare || !digest(binding) || copy.requestDigestSha256 !== binding) return { ...plain, error: refusal({ code: "BINDER_CHANGED" }) };
    const blocked = typeof stop.data?.active !== "boolean" || !Array.isArray(stop.data.kills) || workspaceStop(stop.data);
    return { asked, ...reviewState(copy), blocked: !!blocked };
  } catch (error) {
    if (error.status === 401) throw error;
    return { ...plain, error: error.status === 403 ? "" : refusal(error) };
  }
}

async function load({ me }) {
  const roles = me.roles ?? [];
  const person = me.userId !== "local-demo" && me.userId !== "bootstrap-admin";
  const owner = person && roles.includes("OWNER") && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const base = { ...clear, owner, auditor: person && (roles.includes("AUDITOR") || roles.includes("OWNER")), workspace: workspaceName() };
  try {
    if (params.has("binderId")) return { ...base, ...await loadFile(params.get("binderId")) };
    if (params.has("approval")) return { ...base, ...await question(params.get("approval"), me) };
    return { ...base, ...await loadNew(owner) };
  } catch (error) {
    if (!error.status || error.status === 401) throw error;
    return { ...base, missing: true, error: refusal(error) };
  }
}

function render(state) {
  if (state.missing) return missingFile(state.damaged, state.error);
  if (state.file) return savedFile(state);
  if (state.preview) return reading(state);
  return state.asked ? askedFile(state) : newFile(state);
}

let working = false;
async function making(api, work) {
  if (working) return;
  working = true;
  const note = document.getElementById("f-busy");
  if (note) note.textContent = "AMC puts it together. This can take a minute.";
  try {
    await work();
  } catch (error) {
    if (!error.status || error.status === 401) throw error;
    const { asked, file, form } = api.state;
    if (file && ["BINDER_CHANGED", "BINDER_DUPLICATE"].includes(error.code)) return api.draw({ missing: true, error: refusal(error) });
    if (error.status === 403 && !file && !asked && /requires role|directly on this computer/i.test(error.message)) {
      return api.draw({ ...clear, preview: null, owner: false });
    }
    const privateParts = !asked && !file && error.code === "BINDER_PRIVATE_TEXT" ? (error.data?.parts ?? []).filter(optional) : [];
    if (asked && error.code?.startsWith("APPROVAL_")) {
      return api.draw({ ...clear, preview: null, error: refusal(error) });
    }
    const restart = !file && !asked && ["BINDER_CHANGED", "BINDER_PRIVATE_TEXT", "AUDIT_SELECTION"].includes(error.code);
    const end = { BINDER_CHANGED: "STALE", SHARE_DENIED: "DENIED", SHARE_EXPIRED: "EXPIRED", SHARE_USED: "CONSUMED", SHARE_PENDING: "PENDING" }[error.code];
    api.draw({ ...(restart ? { ...clear, form, preview: null } : {}), ...(asked && end ? { asked: { ...asked, status: end }, preview: null } : {}),
      error: refusal(error), privateParts });
  } finally {
    working = false;
    if (note) note.textContent = "";
  }
}

function look(api, form) {
  return making(api, async () => {
    const body = selection(form);
    if (!body) return api.draw({ error: "Choose an agent or the workspace, a reader and valid days through today." });
    const original = api.state.form;
    let preview, items;
    try {
      [preview, items] = await Promise.all([apiPost("/audit/binder/preview", body), waiting()]);
    } catch (error) {
      if (api.state.form === original && error.code === "BINDER_PRIVATE_TEXT") api.set({ form });
      throw error;
    }
    if (api.state.form !== original) return;
    const pending = items.find(q => q.status === "PENDING" && q.you === "decide" && !q.stopped && (form.scope === "*" || q.agentId === form.scope));
    api.draw({ ...reviewState(preview), form, pending: pending && rowFacts(pending, Date.now()).to });
  });
}

function address(key, id) {
  history.replaceState(null, "", `./auditBinder?${key}=${encodeURIComponent(id)}`);
}

async function publish(api, body) {
  const result = await apiPost("/audit/binder/export", body);
  if (api.state.signedOut) return;
  if (result.approvalRequestId) {
    const id = result.approvalRequestId;
    address("approval", id);
    api.draw({ ...clear, preview: null, asked: { id, status: "PENDING" } });
    api.draw(await question(id, api.me));
    return;
  }
  const { binder, checkCode, outFile, sha256 } = result;
  const s = api.state.preview?.selection ?? (api.state.form && selection(api.state.form));
  const file = { binderId: binder.binderId, generatedTs: result.signature?.signedTs ?? binder.generatedTs, scopeType: binder.scope.type, scopeId: s?.scopeId ?? binder.scope.idHash,
    checkCode, sha256, file: outFile, binder };
  address("binderId", file.binderId);
  api.draw({ ...clear, preview: null, asked: null, file, fresh: true });
  api.set({ fresh: false });
}

function confirmed(state) {
  return state.preview.expiresTs > Date.now() && state.read && sequence(state.preview).every(kind => state.opened.includes(kind));
}

function decide(api, decision) {
  return making(api, async () => {
    const { asked, preview } = api.state;
    if (!asked || !preview || api.state.blocked || preview.expiresTs <= Date.now() || (decision === "APPROVE_EXECUTE" && !confirmed(api.state))) return;
    const reason = document.getElementById("f-reason").value.trim();
    const answer = await apiPost(requestPath(asked.id) + "/decide", { decision, ...(reason && { reason }), expectedRequestDigestSha256: preview.requestDigestSha256 });
    window.dispatchEvent?.(new Event("amc-requests-changed")); // the number beside Approvals counts again (look/frame.js)
    if (answer?.approval?.approvalRequestId !== asked.id || !answer.approval.status) return api.draw({ ...clear, preview: null, error: "Check the question before answering again." });
    api.draw({ ...clear, preview: null, answered: decision === "DENY" ? "You said no." : "You said yes." });
    api.draw(await question(asked.id, api.me));
  });
}

const acts = {
  look: (_, __, api) => look(api, api.state.form),
  toggle(kind, _, api) {
    if (!optional(kind) || api.state.asked) return;
    const { form } = api.state;
    const omit = form.omit.includes(kind) ? form.omit.filter(k => k !== kind) : [...form.omit, kind];
    return look(api, { ...form, omit });
  },
  edit(_, __, api) {
    if (working) return;
    history.replaceState(null, "", "./auditBinder");
    api.draw({ ...clear, preview: null, asked: null, answered: "" });
  },
  paper(kind, _, api) {
    if (working) return;
    const { preview, opened } = api.state;
    if (!sequence(preview).includes(kind)) return;
    const content = sheet(preview, kind);
    api.show(content, { label: PAPERS[kind], look: "f-pop" });
    document.querySelector(".f-pop .pop-in")?.scrollTo(0, 0);
    if (!opened.includes(kind)) {
      api.set({ opened: [...opened, kind] });
      if (api.state.opened.length === sequence(preview).length && !api.state.expired && !api.state.blocked) document.getElementById("f-read").disabled = false;
    }
  },
  member(i, _, api) {
    if (working) return;
    const file = api.state.preview.files[i];
    api.show(fileSheet(file), { label: file.path, look: "f-pop" });
  },
  make: (_, __, api) => making(api, () => {
    if (!api.state.owner || api.state.asked || !confirmed(api.state)) return;
    const { reviewId, digest, externalShare } = api.state.preview;
    return publish(api, { reviewId, digest, externalShare });
  }),
  yes: (_, __, api) => decide(api, "APPROVE_EXECUTE"),
  no: (_, __, api) => decide(api, "DENY"),
  again: (_, __, api) => making(api, async () => api.draw(await question(api.state.asked.id, api.me))),
  agreed: (_, __, api) => making(api, () => {
    if (api.state.owner && api.state.asked.status === "QUORUM_MET") return publish(api, { approvalRequestId: api.state.asked.id });
  }),
  copyCode: (_, button, api) => api.copy(api.state.file.checkCode, { button }),
  save: (_, __, api) => making(api, async () => {
    try {
      await apiDownload(binderPath(api.state.file.binderId) + "/file");
    } catch (error) {
      // apiDownload retains the HTTP status only. This route has one refusal for each of these statuses.
      const code = { 403: "SHARE_REQUIRED", 404: "BINDER_MISSING", 409: "BINDER_DUPLICATE" }[error.status];
      if (!code) throw error;
      api.draw({ error: refusal({ code }) });
    }
  }),
  check: (_, __, api) => making(api, async () => {
    const next = await loadFile(api.state.file.binderId);
    api.draw({ ...clear, ...next, again: true });
  })
};

function mount(main, api) {
  const update = ({ target }) => {
    if (target.id === "f-read") return api.draw({ read: target.checked });
    if (target.form?.id !== "f-choose" || !target.name) return;
    const old = api.state.form;
    const form = { ...old, [target.name]: target.type === "checkbox" ? target.checked : target.value };
    if (target.name === "kind" && old.name === READERS[old.kind]) form.name = READERS[form.kind];
    if (target.matches("select, [type=checkbox]")) api.draw({ form, error: "", privateParts: [] });
    else {
      api.set({ form });
      if (target.name === "name") fill(main.querySelector(".f-front p span"), html`For ${form.name}`);
    }
  };
  main.addEventListener("input", update);
  const { preview, asked } = api.state;
  const tick = () => {
    if (document.hidden || working) return;
    if (preview) {
      const warning = timeLeft(preview.expiresTs);
      if (warning !== api.state.warning) api.draw({ warning, expired: preview.expiresTs <= Date.now() });
    } else if (asked?.status === "PENDING") void acts.again(null, null, api).catch(() => api.say("AMC did not answer. Look again."));
  };
  const timer = preview || asked?.status === "PENDING" ? setInterval(tick, preview ? 1000 : 30000) : null;
  document.addEventListener("visibilitychange", tick);
  if (api.state.owner && !api.state.file && !api.state.missing && !asked && !preview && !api.state.cacheAsked) {
    api.set({ cacheAsked: true });
    void perhaps("/audit/binders").then(({ cache }) => {
      if (cache?.status === "HELD" && !api.state.signedOut) api.draw({ held: true });
    });
  }
  return () => {
    clearInterval(timer);
    main.removeEventListener("input", update);
    document.removeEventListener("visibilitychange", tick);
  };
}

void start({ page: "auditBinder", title: "Case file", place: "evidence", load, render, acts, mount });
