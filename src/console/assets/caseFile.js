// A case file: one sealed file with the results about one agent. Three views in one page: a new file, a file that is
// there (?binderId=), and a question to two people before a file goes outside (?approval=).
import { apiGet, apiPost } from "./api.js";
import { askAgents, askNames } from "./evidence/ask.js";
import { WHOLE, askedFile, missingFile, newFile, savedFile } from "./caseFile/view.js";
import { refusal } from "./caseFile/words.js";
import { start } from "./look/frame.js";

const asked = new URLSearchParams(location.search);
const [binderId, approval] = [asked.get("binderId"), asked.get("approval")];

/** The server answers 422 when the seal does not fit or the key is not known. The words for it are in the same body. */
async function checkFile(id) {
  try {
    return await apiGet(`/audit/binders/${encodeURIComponent(id)}/verify`);
  } catch (error) {
    if (error.status === 422 && error.data) return error.data;
    throw error;
  }
}
const askedState = async (id) => ({ id, status: (await apiGet(`/approvals/requests/${encodeURIComponent(id)}/view`)).status });
const selection = (scope) => (scope === WHOLE ? { scopeType: "WORKSPACE", scopeId: "workspace" } : { scopeType: "AGENT", scopeId: scope });

/** A small question that may fail: the page then does without its answer. */
const perhaps = (path) => apiGet(path).catch(() => ({}));

async function loadFile() {
  const { exports, unreadable } = await apiGet("/audit/binders");
  const file = exports?.find((row) => row.binderId === binderId);
  if (!file) return { file: null, damaged: unreadable?.length ?? 0 };
  const [verify, names] = await Promise.all([checkFile(binderId).catch((error) => { if (error.status === 404) return null; throw error; }),
    file.scopeType === "AGENT" ? askAgents().then(({ named }) => askNames([file.scopeId], named), () => ({})) : {}]);
  return { file: verify && file, verify, names };
}

async function loadNew(mayMake) {
  const { ids, named } = await askAgents();
  const wish = asked.get("agent");
  const [names, vault, options] = await Promise.all([askNames(ids, named), mayMake ? perhaps("/api/v1/vault/status") : {}, mayMake ? perhaps("/api/v1/a4/options") : {}]);
  // The agent comes from the list of AMC, never from the address alone: AMC would make an empty file for an unknown one.
  return { agents: ids.map((id) => ({ id, name: names[id] })), scope: ids.includes(wish) ? wish : ids[0], preview: null, read: false, held: false,
    locked: vault.data?.unlocked === false, readOnly: options.data?.workspace?.readOnly === true };
}

async function load({ me }) {
  const roles = me.roles ?? [];
  const owner = roles.includes("OWNER");
  const operator = owner || roles.includes("OPERATOR");
  const view = binderId ? await loadFile() : approval ? { asked: await askedState(approval) } : await loadNew(operator);
  return { owner, operator, ...view };
}

const render = (state) => (binderId ? (state.file ? savedFile(state) : missingFile(state.damaged)) : approval ? askedFile(state) : newFile(state));

let working = false;
/** A press that makes something, one at a time. When AMC refuses, the page says why in its own words and stays as it is. */
async function making(api, work) {
  if (working) return;
  working = true;
  const note = document.getElementById("f-busy");
  if (note) note.textContent = "AMC puts it together. This can take a minute.";
  try {
    await work();
  } catch (error) {
    if (error.status === 401 || !error.status) throw error;
    api.toast(refusal(error), { stay: true });
  } finally {
    working = false;
    if (note) note.textContent = "";
  }
}
/** The new file has an address of its own, so that a reload shows the same file again. */
const openFile = (answer) => {
  if (!answer?.binder?.binderId) throw new Error("AMC did not say which file it made. Look at the list of case files.");
  location.assign(`./auditBinder?binderId=${encodeURIComponent(answer.binder.binderId)}`);
};

const acts = {
  look: (_, __, api) => making(api, async () => {
    const { scope } = api.state;
    const { binder } = await apiPost("/audit/binder/create", selection(scope));
    if (api.state.scope === scope) api.draw({ preview: binder, read: false });
  }),
  make: (_, __, api) => making(api, async () => openFile(await apiPost("/audit/binder/export", selection(api.state.scope)))),
  share: (_, __, api) => making(api, async () => {
    const { approvalRequestId } = await apiPost("/audit/binder/export", { ...selection(api.state.scope), externalShare: true });
    location.assign(`./auditBinder?approval=${encodeURIComponent(approvalRequestId)}`);
  }),
  async again(_, __, api) {
    api.draw({ asked: await askedState(approval) });
    api.say("AMC looked again.");
  },
  agreed: (_, __, api) => making(api, async () => openFile(await apiPost("/audit/binder/export", { approvalRequestId: approval }))),
  async check(_, __, api) {
    api.draw({ verify: await checkFile(binderId), again: true });
  }
};

function mount(main, api) {
  const change = ({ target }) => {
    // Another agent is another file. What a person read before does not count for it.
    if (target.id === "f-scope") api.draw({ scope: target.value, preview: null, read: false });
    if (target.id === "f-read") api.draw({ read: target.checked });
  };
  main.addEventListener("change", change);
  // This question makes the server check every file, so it waits until the page stands.
  if (!binderId && !approval) void apiGet("/audit/binders").then(({ cache }) => { if (cache?.status === "HELD") api.draw({ held: true }); }, () => undefined);
  return () => main.removeEventListener("change", change);
}

void start({ page: "auditBinder", title: "Case file", place: "evidence", load, render, acts, mount });
