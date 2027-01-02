import { priceWarning } from "./houseRules/facts.js";
import { esc } from "./pageKit.js";

const limits = [
  ["daily", "maxLlmRequests", "Daily model requests"],
  ["daily", "maxLlmTokens", "Daily model tokens"],
  ["daily", "maxCostUsd", "Daily spend in USD"],
  ["perMinute", "maxLlmRequests", "Model requests per minute"],
  ["perMinute", "maxLlmTokens", "Model tokens per minute"]
];

// Keep the JSON draft authoritative. An edit changes one field and preserves other agents and advanced settings.
export function bindBudgetFields(doc, agentId) {
  const draft = doc.getElementById("budgetsDraft");
  const fields = doc.getElementById("budgetFields");
  const warning = doc.createElement("p");
  warning.id = "budgetPrice";
  warning.setAttribute("role", "status");
  warning.style.color = "var(--warn)";
  fields.after(warning);
  function explain(policy) {
    warning.textContent = priceWarning(policy?.daily?.maxCostUsd, policy, Date.now());
    warning.hidden = !warning.textContent;
  }
  function refresh() {
    let policy;
    try { policy = JSON.parse(draft.value)?.budgets?.perAgent?.[agentId]; }
    catch { explain(null); fields.textContent = "Correct the JSON before editing individual limits."; return; }
    explain(policy);
    if (!policy?.daily || !policy.perMinute) {
      fields.textContent = "No individual budget for " + agentId + ". An owner can add one in Edit as JSON.";
      return;
    }
    fields.innerHTML = limits.map(([period, key, label], i) =>
      '<label>' + label + '<input type="number" data-limit="' + i + '" data-roles="OWNER" value="' +
      esc(String(policy[period][key] ?? "")) + '" ' +
      (key === "maxCostUsd" ? 'aria-describedby="budgetPrice" step="any" placeholder="No dollar cap"' : 'required min="1" step="1"') + '></label>'
    ).join("");
  }
  fields.addEventListener("input", event => {
    const input = event.target;
    const [period, key] = limits[Number(input.dataset.limit)];
    const parsed = JSON.parse(draft.value);
    const value = input.valueAsNumber;
    if (key === "maxCostUsd") input.setCustomValidity(value <= 0 ? "Enter a positive amount or leave it blank." : "");
    if (!input.validity.valid) return;
    parsed.budgets.perAgent[agentId][period][key] = input.value === "" ? null : value;
    draft.value = JSON.stringify(parsed, null, 2);
    explain(parsed.budgets.perAgent[agentId]);
  });
  draft.addEventListener("input", refresh);
  refresh();
}

export function pageRows(body, onShow = () => {}) {
  const size = 50;
  const rows = Array.from(body.rows ?? body.children);
  if (rows.length <= size) { onShow(0, rows.length); return; }
  const controls = body.ownerDocument.createElement("div");
  controls.className = "row wrap";
  controls.innerHTML = '<button type="button" class="secondary">Previous</button><span role="status"></span><button type="button" class="secondary">Next</button>';
  const [back, message, next] = controls.children;
  let first = 0;
  function show() {
    const last = Math.min(first + size, rows.length);
    rows.forEach((row, index) => { row.hidden = index < first || index >= last; });
    message.textContent = "Showing " + (first + 1) + " to " + last + " of " + rows.length;
    back.disabled = first === 0;
    next.disabled = last === rows.length;
    onShow(first, last);
  }
  back.onclick = () => { first -= size; show(); };
  next.onclick = () => { first += size; show(); };
  (body.closest("table") ?? body).after(controls);
  show();
}

/** Add a copy action only for a single displayed AMC command. Never execute the copied text. */
export function supportPage(doc, drawCommand) {
  const root = doc.getElementById("app");
  if (!root || typeof MutationObserver === "undefined") return;
  const loading = doc.createElement("p");
  loading.id = "pageLoading";
  loading.setAttribute("role", "status");
  const timer = setTimeout(() => {
    root.before(loading);
    loading.textContent = "Loading…";
  }, 300);
  function enhance(target) {
    if (root.childElementCount) {
      clearTimeout(timer);
      loading.remove();
    }
    if (target.nodeType !== 1) return;
    for (const code of target.querySelectorAll("code")) {
      if (code.dataset.copy || code.closest("a,button,pre") || !/^amc [a-z][^\r\n]*$/.test(code.textContent) || (!drawCommand && code.textContent.length > 205)) continue;
      if (code.closest(".cmd")) continue;
      code.dataset.copy = "1";
      if (drawCommand) {
        code.insertAdjacentHTML("beforebegin", String(drawCommand(code.textContent, "In a terminal")));
        code.remove();
        continue;
      }
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "secondary";
      button.textContent = "Copy command";
      button.onclick = async () => {
        try { await navigator.clipboard.writeText(code.textContent); button.textContent = "Copied"; }
        catch { button.textContent = "Select the command to copy it"; }
      };
      code.after(button);
    }
    for (const body of target.querySelectorAll("tbody")) {
      if (body.rows.length > 50 && !body.dataset.paged) {
        body.dataset.paged = "yes";
        pageRows(body);
      }
    }
  }
  enhance(root);
  new MutationObserver(events => {
    for (const event of events) for (const node of event.addedNodes) enhance(node);
  }).observe(root, { childList: true, subtree: true });
}

export function workspaceLinks(owner) {
  const pages = [
    ...(owner ? [["users", "People and roles", "Manage who can sign in."]] : []),
    ["trust", "Trust", "Inspect the trust settings and signing keys."],
    ["integrations", "Connections", "Check agent connections and hooks."],
    ["ops", "Maintenance", "Check readiness, retention and backups."],
    ["budgets", "Budgets", "Review your agent’s limits."],
    ["leases", "Passes", "Grant one model for a short time or revoke access."]
  ];
  return '<p>Use the colour theme control in the menu to change the appearance.</p>' +
    pages.map(([path, label, detail]) => '<section class="card"><h3><a href="./' + path + '">' +
      label + '</a></h3><p>' + detail + '</p></section>').join("");
}
