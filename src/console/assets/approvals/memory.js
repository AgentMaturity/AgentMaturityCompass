import { apiNativeRequest, getCurrentUser } from "../api.js";
import { visible } from "../hpKit.js";
import { demo, owner, stamp } from "../home/facts.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { admin, changed, digest, safeId } from "./facts.js";
import { readable } from "./call.js";
import { data } from "./read.js";

export async function readMemory(route, base) {
  const query = "?agentId=" + encodeURIComponent(route.agent);
  const held = await data("console/memory/held" + query);
  if (held.agentId !== route.agent || !Array.isArray(held.held)) throw new Error();
  if (!route.id) {
    const recall = await data("memory" + query).catch(() => null);
    return { ...base, ...route, held, recall };
  }
  const row = held.held.find(r => r.memoryId === route.id);
  if (!row?.item || row.status !== "pending") throw Object.assign(new Error(), { code: "MEMORY_CHANGED" });
  const q = base.waiting?.items.find(q => q.kind === "memory" && q.id === route.id && q.agentId === route.agent);
  return { ...base, ...route, item: row.item, q, secure: Boolean(globalThis.isSecureContext) };
}

export function memoryFacts(s) {
  const { item, q, me, id, agent } = s;
  const end = Date.parse(item.expiresAt);
  const current = item.agentId === agent && item.memoryId === id && item.status === "pending" && end > s.now &&
    q?.kind === "memory" && q.agentId === agent && q.id === id && q.expiresTs === end && digest(item.itemSha256);
  const local = current && !admin(me) && s.secure && owner(me) && me.nativeCsrfToken && q.you === "decide" &&
    s.waiting?.person?.username === me.username;
  const shown = current && typeof item.summary === "string" && item.summary.trim() && Array.isArray(item.allowedConsumers) && readable(item);
  return { title: "May it remember this?", subject: "AMC noted this from a run of " + (q?.agentName || agent) + ".",
    question: "Keep this note?", required: 1, received: 0, status: "PENDING", created: Date.parse(item.createdAt), end,
    yes: local && shown, no: local, shown, after: item.allowedConsumers?.includes("native")
      ? "Chats can use it if the agent has permission to search memory." : "It is accepted. The agent’s chats cannot use it.",
    deny: "AMC removes the text.", idle: "The note stays out of use.",
    warning: !current ? changed : !shown ? "AMC cannot show the whole note. You cannot accept it here."
      : !s.secure ? "Use HTTPS or open AMC on this computer to decide." : !local ? "Only an owner signed in on this computer can decide here."
        : "AMC checks your password again for this decision." };
}

export function memoryPaper(s) {
  const item = s.item;
  const command = "amc memory show " + s.id + " --agent " + s.agent;
  const terminal = safeId(s.agent) && safeId(s.id);
  return html`<article class="paper d-pad d-stack"><header class="d-to">To remember</header>
    <p class="d-big d-text">${visible(item.summary)}</p>
    <p>${item.lessonType} · ${item.affectedResource?.path || item.affectedResource?.kind}</p>
    <p>May be used by ${item.allowedConsumers?.join(", ") || "no listed user"}.</p>
    <p>From run ${item.sourceRunId || item.sourceEpisodeId || "unknown"}</p>
    <p class="small">Fingerprint ${item.itemSha256}</p></article>
    <div><h2>Note details</h2><pre>${visible(JSON.stringify(item, (key, value) => value ?? "Not set", 2))}</pre></div>
    ${terminal && cmd(command, "Read this note in a terminal")}
    ${terminal && s.q?.you === "terminal" && html`<p>AMC asks for this answer in a terminal. Read the original note and check its fingerprint there first.</p>`}`;
}

const recallOwner = me => !admin(me) && owner(me) && !!me.nativeCsrfToken;
function recallList(s) {
  const rows = s.recall?.items;
  return html`<section class="d-stack"><h2>Notes available to chats</h2>
    <p>These notes still need permission to search memory. Removing one stops future use in chats. The lesson and past chats remain.</p>
    ${!rows ? "AMC could not check the list of accepted notes." : !rows.length ? "No notes are available to chats." :
      table(["Item", "Review event", "Expires", "File", "Action"], rows.map((item, i) => [
        item.memoryId, item.reviewEventId, stamp(Date.parse(item.expiresAt)), item.projected ? "Current" : "Rebuild needed",
        recallOwner(s.me) ? btn(s.confirm === i ? "Confirm removal" : "Remove from recall", { act: "remove", val: i }) : "An owner can remove this."
      ]))}
    <p role="status" id="nativeMemoryReceipt" ${s.notice && html`data-result`}>${s.notice}</p></section>`;
}

export function memoryList(s) {
  const { held: rows, total } = s.held;
  const counts = new Map();
  for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
  return html`<section id="app" class="d-stack">${btn("Approvals", { icon: "back", to: "./approvals", quiet: true })}
    <h1>Held memory</h1>
    <p>These are notes of your agents. What AMC knows about you stands in <a href="./about-you">About you</a>.</p>
    <form class="d-fields" data-act="agent"><label>Agent<input id="agentPicker" name="agent" value="${s.agent}" maxlength="128" required></label>
    <button type="submit" class="btn">Show</button></form>
    <div class="d-stack" data-lamp><h2>Notes held from use</h2>
    ${rows.length ? html`<p>${[...counts].map(([status, n]) => status.replaceAll("-", " ") + " · " + n).join(" / ")}</p>
      ${rows.map(r => html`<article class="paper d-pad d-stack"><p>${r.memoryId || "Unreadable file"} · ${r.status.replaceAll("-", " ")}</p>
        <p>${visible(r.reason)}</p>${r.item && html`<p class="d-text">${visible(r.item.summary)}</p>
        <p>Written ${stamp(Date.parse(r.item.createdAt))}</p><code>${r.item.itemSha256}</code>`}
        ${r.item && r.status === "pending" && btn("Read the note", { to: "./memory?agent=" + encodeURIComponent(s.agent) + "&item=" + encodeURIComponent(r.memoryId) })}</article>`)}`
      : "No memory items are held for this agent."}
    ${total > rows.length && html`<p>Showing ${rows.length} of ${total}. Open the rest in a terminal.</p>`}</div>
    ${safeId(s.agent) && cmd("amc memory retrieve --agent " + s.agent + " --pending", "Pending notes in a terminal")}
    ${recallList(s)}
    <details><summary>Decide in a terminal</summary><p>Read the note and its fingerprint with <code>amc memory show &lt;id&gt; --agent ${s.agent}</code>.
    Add <code>--accept &lt;digest&gt;</code> or <code>--reject &lt;digest&gt;</code> to record the answer. Refusing removes the text.</p></details></section>`;
}

export const memoryActs = {
  agent(value, form) {
    const agent = form.elements.agent.value.trim();
    if (safeId(agent)) location.assign("./memory?agent=" + encodeURIComponent(agent));
    else { form.elements.agent.setCustomValidity("Enter an agent ID."); form.reportValidity(); form.elements.agent.setCustomValidity(""); }
  },
  async remove(value, button, api) {
    const s = api.state, i = Number(value);
    if (s.busy || s.signedOut || !recallOwner(s.me) || demo(s.me) || getCurrentUser()?.nativeCsrfToken !== s.me.nativeCsrfToken) return;
    if (s.confirm !== i) return api.draw({ confirm: i, notice: "Only future use in chats stops. The source lesson and earlier chats remain." });
    api.set({ busy: true });
    const { memoryId, reviewEventId } = s.recall.items[i];
    try {
      const out = await apiNativeRequest("/api/v1/memory?agentId=" + encodeURIComponent(s.agent), {
        method: "DELETE", nativeCsrfToken: s.me.nativeCsrfToken, body: { memoryId, reviewEventId } });
      if (!api.state.signedOut) api.draw({ busy: false, confirm: null, recall: { items: s.recall.items.filter((_, j) => i !== j) },
        notice: "Removed from recall. Signed receipt " + out.auditEventId + "." + (out.refreshed ? "" : " Rebuild the file with amc memory retrieve --rebuild-native for this agent.") });
    } catch {
      if (!api.state.signedOut) api.draw({ busy: false, confirm: null, notice: "Removal could not be confirmed. Refresh this page and check the signed record." });
    }
  }
};
