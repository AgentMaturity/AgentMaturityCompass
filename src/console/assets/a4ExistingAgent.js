import { esc } from "./a4View.js";
import { API, uuid } from "./a4Send.js";
import { practiceResults } from "./a4TrialView.js";

const button = (action, text, secondary = false) =>
  `<button type="button" data-action="${action}"${secondary ? ' class="secondary"' : ""}>${esc(text)}</button>`;
const back = button("back", "All connections", true);
const revoke = button("revoke", "Revoke access", true);
const dateLabel = time => new Date(time).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });

/** Existing signed routes only. The owner can review and withdraw an approval without sending a prompt. */
export function mountExistingAgent(panel, post) {
  if (!panel) return;
  const area = panel.querySelector("[data-agent-content]");
  const alert = panel.querySelector('[role="alert"]');
  const request = body => post(API + "/connections/practice", body);
  let busy = false, review, active, targets = [];
  function show(html) {
    area.innerHTML = html;
    const heading = area.querySelector("h3");
    if (heading) { heading.tabIndex = -1; heading.focus(); }
  }
  async function update(fn) {
    if (busy) return;
    busy = true;
    panel.setAttribute("aria-busy", "true");
    alert.hidden = true;
    const controls = [...area.querySelectorAll("button, input, select")];
    controls.forEach(node => { node.disabled = true; });
    try { await fn(); }
    catch (error) {
      alert.hidden = false;
      alert.textContent = error.message || "Could not check this connection. Review the agent’s signed settings.";
      alert.tabIndex = -1;
      alert.focus();
    } finally {
      busy = false;
      panel.removeAttribute("aria-busy");
      controls.forEach(node => { node.disabled = false; });
    }
  }
  async function list(message = "") {
    const available = await request({ action: "choices" });
    active = review = null;
    targets = available.targets;
    const rows = targets.map((item, i) => `<div class="try-existing-row">
      <span><strong>${esc(item.agentId)} · ${esc(item.model)}</strong><br>Until ${esc(dateLabel(item.expiresAt))}</span>
      <div data-index="${i}">${button("inspect", "Open")} ${revoke}</div></div>`);
    show(`<h3>${esc(message || "Test a connected agent")}</h3>
      ${rows.join("")}${available.more ? "<p>Showing the 50 most recent approvals.</p>" : ""}
      ${available.unavailable ? "<p>Some earlier approvals no longer verify. Review each connection you still need.</p>" : ""}
      ${!available.agents.length ? "<p>No signed gateway agents here yet. Choose an example above to start with a model directly.</p>" :
        `<p>Use an agent already connected to this workspace’s gateway. This sends nothing until you choose to run a test.</p>
         <form><label for="existingId">Connected agent</label><select id="existingId" name="agentId">
           ${available.agents.map(id => `<option>${esc(id)}</option>`).join("")}</select>
           <label for="existingModel">Model on this agent</label>
           <input id="existingModel" name="model" autocomplete="off" placeholder="Exact model name" required maxlength="128">
           <button type="submit">Review connection</button></form>`}`);
  }
  function connection() {
    const access = active ? `Approved until ${esc(dateLabel(active.expiresAt))}` : "Review this connection";
    show(`<h3>${access}</h3><div class="try-existing-row"><strong>${esc(review.agentId)} · ${esc(review.model)}</strong>
      <samp>${esc(review.destination)}</samp></div>
      <p>One test sends ten made-up inbox decisions in a single request. The provider may charge for it. AMC records the exchange.</p>
      <p class="try-warn">Use a test agent with real-world actions switched off. AMC sends no tools. The other service controls what it does internally.</p>
      ${active ? "" : "<p>Approval lets workspace owners run these tests for 30 days. It sends nothing on its own.</p>"}
      <div class="try-actions">${back}${active ? revoke + button("send", "Send 10 fictional tickets") : button("approve", "Approve for 30 days")}</div>`);
  }
  panel.addEventListener("toggle", () => {
    if (panel.open && !area.childElementCount) void update(() => list());
  });
  panel.addEventListener("submit", event => {
    event.preventDefault();
    event.stopPropagation();
    const form = new FormData(event.target);
    void update(async () => {
      review = await request({ action: "review", agentId: form.get("agentId"), model: form.get("model").trim() });
      connection();
    });
  });
  panel.addEventListener("click", event => {
    const control = event.target.closest("button[data-action]");
    if (!control) return;
    event.stopPropagation();
    void update(async () => {
      const index = control.closest("[data-index]")?.dataset.index;
      const selected = index !== undefined ? targets[Number(index)] : active;
      switch (control.dataset.action) {
        case "back": return list();
        case "inspect":
          review = await request({ action: "inspect", targetId: selected.targetId });
          active = selected;
          return connection();
        case "approve":
          active = await request({ action: "register", agentId: review.agentId, model: review.model, digest: review.digest });
          return connection();
        case "revoke":
          await request({ action: "revoke", targetId: selected.targetId });
          return list("Approval removed");
        case "send": {
          control.textContent = "Waiting for the agent…";
          try {
            const data = await request({ action: "run", targetId: selected.targetId, clientRequestId: uuid() });
            show(`${practiceResults(data, selected.agentId + " · " + selected.model)}
              <p>AMC checked both gateway receipts. This does not verify what the agent did outside the gateway.</p>
              <div class="try-actions">${back}${revoke}${button("inspect", "Review another test")}</div>`);
          } finally { control.textContent = "Send 10 fictional tickets"; }
        }
      }
    });
  });
}
