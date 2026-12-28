import { startTool } from "./look/tool.js";
import { card, showResult } from "./pageKit.js";
import { pickOne, pickTeam } from "./pickOne.js";
import { apiGet, apiPost, applyRoleGates, onClaims } from "./api.js";
import { installClaimStrip } from "./components/claimBadge.js";
import { renderBenchPercentileTable } from "./components/benchPercentileTable.js";
import { renderBenchWarnings } from "./components/benchWarnings.js";

async function loadLatest() {
  return apiGet("/bench/comparison/latest").catch(() => ({ latest: null, exists: false }));
}

function render(root, latest) {
  root.innerHTML = `
    ${card(
      "Choose what to compare",
      `
      <div class="row wrap">
        <label for="benchScope">Compare results for</label>
        <select id="benchScope">
          <option value="workspace">workspace</option>
          <option value="node">team</option>
          <option value="agent">agent</option>
        </select>
        <label>Workspace, team or agent ID<input id="benchScopeId" placeholder="Workspace, team or agent ID" /></label>
        <label>Results to compare with<input id="benchAgainst" placeholder="imported or registry:<id>" value="imported" /></label>
        <button class="btn go" id="benchCompareRun" data-roles="OWNER,OPERATOR">Compare results</button>
      </div>
      <pre id="benchCompareOut" class="scroll muted"></pre>
    `
    )}
    ${card("Percentiles", `<div id="benchPercentiles"></div>`)}
    ${card("Warnings", `<div id="benchWarnings"></div>`)}
    ${card("Comparison group", `<pre id="benchPeer" class="scroll"></pre>`)}
  `;

  const comparison = latest?.latest ?? null;
  if (!comparison) root.insertAdjacentHTML("afterbegin", '<p>No comparison yet. <a href="./benchmarks">Check the benchmark data</a>, then choose the scope below.</p>');
  renderBenchPercentileTable(document.getElementById("benchPercentiles"), comparison?.percentiles ?? {});
  renderBenchWarnings(document.getElementById("benchWarnings"), comparison?.warnings ?? []);
  const group = document.getElementById("benchPeer");
  group.textContent = comparison?.peerGroup ? JSON.stringify(comparison.peerGroup, null, 2) : "";
  if (!comparison?.peerGroup) group.before(Object.assign(document.createElement("p"), {
    className: "empty-state", textContent: "Compare saved results to see which group they belong to."
  }));
  applyRoleGates(root);
}

/** Only a team or an agent needs a name. The whole workspace needs none. */
function offerScope() {
  const scope = document.getElementById("benchScope"), field = document.getElementById("benchScopeId");
  const show = async () => {
    field.value = "";
    const own = field.closest("label");
    own.hidden = scope.value === "workspace";
    if (scope.value === "node") await pickTeam(field);
    if (scope.value === "agent") await apiGet("/agents").then(({ agents }) => pickOne(field, "Agent", agents.map(({ id }) => ({ value: id, name: id })), "No agent yet"), () => undefined);
    if (field.previousPick) field.previousPick.hidden = own.hidden;
  };
  scope.addEventListener("change", show);
  void show();
}

function wireActions() {
  offerScope();
  const out = document.getElementById("benchCompareOut");
  document.getElementById("benchCompareRun")?.addEventListener("click", async () => {
    try {
      const scope = document.getElementById("benchScope")?.value || "workspace";
      const id = document.getElementById("benchScopeId")?.value || "workspace";
      const against = document.getElementById("benchAgainst")?.value || "imported";
      const result = await apiPost("/bench/compare", { scope, id, against });
      showResult(out, result);
      const latest = await loadLatest();
      render(document.getElementById("app"), latest);
      wireActions();
    } catch (error) {
      out.textContent = String(error);
    }
  });
}

async function main() {
  const app = document.getElementById("app");
  const latest = await loadLatest();
  render(app, latest);
  wireActions();
}

installClaimStrip(document.body.dataset.page, onClaims);
void startTool(main);
