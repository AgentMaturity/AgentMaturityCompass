// "Yes, for this chat": the steps that run without a question until their chat ends. The same list stands above the
// message bar of the chat and on Approvals. AMC decides what a person may see here and end.
import { apiNativeRequest, getCurrentUser } from "../api.js";
import { clock } from "../home/facts.js";
import { html } from "../look/html.js";

const PATH = "/api/v1/approvals/standing";
/** A yes that is wider than one step: what the line says, and what the button says that ends it. */
const WIDE = { "small-changes": ["Small changes run", "Ask me again"], commands: ["Commands run", "End it now"] };

async function read(sessionId) {
  const { steps, others } = await apiNativeRequest(PATH + (sessionId ? "?sessionId=" + encodeURIComponent(sessionId) : ""));
  return [steps, others].flatMap(rows => Array.isArray(rows) ? rows : []);
}
/** Never an error for Approvals: a list that AMC cannot give only leaves its part out. */
export const readAllowed = () => read().catch(() => []);

/** `here`: the chat itself shows them. Approvals has no chat, so each one names its agent. */
export function allowedSteps(steps, here = false) {
  const now = Date.now(), left = steps?.filter(step => step.until === null || Date.parse(step.until) > now) ?? [];
  // A copy of the page from before an update knows no kinds, so everything but these kinds is a step.
  const wide = left.filter(({ covers }) => WIDE[covers]), others = left.filter(({ covers }) => ["exception", "note", "rule"].includes(covers));
  const rest = left.filter(step => !wide.includes(step) && !others.includes(step)), many = rest.length > 1;
  return html`${!here && left.length > 0 && html`<h2>Runs without a question</h2>`}${wide.map(({ id, covers, agentName, givenBy, mine, from, until }) => html`<div class="c-work c-small"><p>${!here && agentName + ". "}${WIDE[covers][0]} without a question${!here && " in a chat"}.
      ${mine ? "You" : givenBy} allowed it at ${clock(Date.parse(from))}. It ends with the chat, or at ${clock(Date.parse(until))}.</p>
      <button type="button" class="btn" data-act="allowed-end" data-val="${id}">${WIDE[covers][1]}</button></div>`)}${rest.length > 0 && html`<details class="c-work c-allowed" id="c-allowed"><summary>${rest.length} ${many ? "steps run" : "step runs"} without a question${here && " in this chat"}.</summary>
    <ul>${rest.map(({ id, command, tool, folder, agentName, givenBy, mine, from, until }) => html`<li>
      ${tool ? html`<strong>${tool}</strong>` : command ? html`<code>${command}</code>` : "A command that AMC cannot show"}
      <p>${!here && agentName + ". "}${!tool && `In ${folder && folder !== "." ? folder : "the main folder"}. `}${mine ? "You" : givenBy} allowed it at ${clock(Date.parse(from))}. It ends with the chat, or at ${clock(Date.parse(until))}.</p>
      <button type="button" class="btn" data-act="allowed-end" data-val="${id}" aria-label="End it now: ${tool || command || "this step"}">End it now</button></li>`)}</ul></details>`}${others.map(({ id, covers, words }) => html`<div class="c-work c-small"><p dir="auto">${words}</p>
      ${id && html`<button type="button" class="btn" data-act="allowed-end" data-val="${id}">End the exception</button>`}${covers === "rule" && html`<a class="btn" href="./ai-rules#which-commands">Open the rules</a>`}</div>`)}`;
}

/** The list as AMC gave it now. Where a yes is gone from it, no answer in this chat says any more until when that yes lasts. */
function withList({ allowed, decisions = {} }, steps) {
  const gone = allowed.steps?.some(({ id }) => !steps.some(step => step.id === id));
  return { allowed: { ...allowed, steps }, ...(gone && { decisions: Object.fromEntries(Object.entries(decisions).map(([key, one]) => [key, one.result?.lasts
    ? { ...one, result: { ...one.result, detail: one.result.detail.replace(one.result.lasts, ""), lasts: "" } } : one])) }) };
}

/**
 * Above the message bar. Read again when another chat is open, when the work of this one began or stopped, and when it asks
 * something new: a question can mean that somebody ended a yes elsewhere. After a failed read the last list stays, and the
 * next drawing reads again.
 */
export function loadAllowed(api, again = false) {
  const task = api.state.chat?.task, sessionId = task?.sessionId;
  if (!sessionId || task.helperId || task.tools !== "workspace" || api.state.stale || document.hidden) return;
  const key = [sessionId, task.state, ...(task.approvals ?? []).map(({ approvalRequestId }) => approvalRequestId)].join(" ");
  if (!again && api.state.allowed?.key === key) return;
  api.set({ allowed: { key, sessionId, steps: api.state.allowed?.sessionId === sessionId ? api.state.allowed.steps : [] } });
  void read(sessionId).catch(() => null).then(steps => {
    const { allowed } = api.state;
    if (api.state.signedOut || allowed?.key !== key) return;
    if (steps === null) api.set({ allowed: { ...allowed, key: "" } });
    else if (JSON.stringify(allowed.steps) !== JSON.stringify(steps)) api.draw(withList(api.state, steps));
  });
}

/** "Small changes without a question" in the menu of the message box, in a chat that runs. AMC writes the yes for this chat down. */
export async function letSmall(api) {
  try {
    await apiNativeRequest(PATH, { method: "POST", body: { sessionId: api.state.chat.task.sessionId }, nativeCsrfToken: getCurrentUser()?.nativeCsrfToken });
    loadAllowed(api, true);
    return true;
  } catch (error) { api.toast(error.message, { stay: true }); return false; }
}

/** "Ask as usual" in the menu of the message box, while small changes or commands run. */
export async function endWide(button, api) {
  for (const { id, covers } of api.state.allowed?.steps ?? []) if (WIDE[covers]) await endHere(id, button, api);
}

/** The line under the message box does not say that the AI asks before a change while such a yes counts in this chat. */
const runs = kind => ({ task, allowed }) => Boolean(task?.sessionId && allowed?.sessionId === task.sessionId
  && allowed.steps?.some(({ covers, until }) => covers === kind && Date.parse(until) > Date.now()));
export const smallRuns = runs("small-changes"), commandsRun = runs("commands");

export const allowedHere = ({ task, allowed }) => task?.sessionId && allowed?.sessionId === task.sessionId ? allowedSteps(allowed.steps, true) : "";

/** The rest of the list, when AMC ended one line and could not give the list again. */
const without = (id, steps) => steps?.filter(step => step.id !== id) ?? [];

async function end(id, button, api, reread) {
  button.disabled = true;
  try {
    const { signed } = await apiNativeRequest(`${PATH}/${encodeURIComponent(id)}/end`, { method: "POST", body: {}, nativeCsrfToken: getCurrentUser()?.nativeCsrfToken });
    await reread();
    api.toast((id.startsWith("sex_") ? "The exception is over, and the rule counts again." : "AMC asks again.") + (signed ? "" : " It could not sign the end, so the record holds it without a signature."));
  } catch (error) {
    button.disabled = false;
    if (error.status === 404) await reread();
    api.toast(error.status === 404 ? "This step asks already." : "AMC did not confirm this. Try again.");
  }
}

/** The press in the chat, and the one on Approvals. */
export const endHere = (id, button, api) => end(id, button, api, async () => {
  const { allowed } = api.state;
  if (!allowed) return;
  const steps = await read(allowed.sessionId).catch(() => without(id, allowed.steps));
  api.draw(withList({ ...api.state, allowed }, steps));
});
export const endAnywhere = (id, button, api) => end(id, button, api, async () => api.draw({ allowed: await read().catch(() => without(id, api.state.allowed)) }));
