import { startTool } from "./look/tool.js";
import { card, showResult, recordRows } from "./pageKit.js";
import { pickApproval } from "./pickOne.js";
import { apiGet, apiPost, applyRoleGates, onClaims } from "./api.js";
import { installClaimStrip } from "./components/claimBadge.js";
import { benchCard } from "./components/benchCard.js";
import { requestBenchPublish, executeBenchPublish } from "./components/benchPublishFlow.js";

async function loadData() {
  const [exportsRes, importsRes, comparisonRes] = await Promise.all([
    apiGet("/bench/exports").catch(() => null),
    apiGet("/bench/imports").catch(() => null),
    apiGet("/bench/comparison/latest").catch(() => null)
  ]);
  return {
    exports: Array.isArray(exportsRes?.exports) ? exportsRes.exports : null,
    imports: Array.isArray(importsRes?.imports) ? importsRes.imports : null,
    latestComparison: comparisonRes?.latest ?? null,
    comparisonRead: Boolean(comparisonRes)
  };
}

function render(root, data) {
  const missing = '<p role="alert">AMC could not read these results. Reload the page to try again.</p>';
  const files = rows => rows ? rows.map(benchCard).join("") : missing;
  const exported = files(data.exports);
  const imported = files(data.imports);
  const comparison = !data.comparisonRead ? missing : data.latestComparison ? `${recordRows(data.latestComparison)}` : `<p class="empty-state">No comparison yet. <a class="btn" href="./benchCompare">Compare two results</a></p>`;
  root.innerHTML = `
    ${card("Results saved here", exported || `<p class="empty-state">Run a score before saving a benchmark. <a class="btn" href="./agent">Run a score</a></p>`)}
    ${card("Results from elsewhere", imported || `<p class="empty-state">No other results yet. <a class="btn" href="./benchRegistry">Look for published results</a></p>`)}
    ${card(
      "Publish",
      `
      <div class="row wrap">
        <label><span class="muted">Agent</span><input id="benchPubAgent" placeholder="default" /></label>
        <label><span class="muted">Benchmark file</span><input id="benchPubFile" placeholder="path/to/file.amcbench" /></label>
        <label><span class="muted">Folder for published results</span><input id="benchPubRegDir" /></label>
        <label><span class="muted">Key file for that folder</span><input id="benchPubRegKey" /></label>
      </div>
      <div class="row wrap">
        <label class="check-row"><input id="benchPubAck" type="checkbox" /> I understand that publishing cannot be undone</label>
        <button id="benchPubReqBtn" class="btn go" data-roles="OWNER">Ask to publish</button>
      </div>
      <div class="row wrap">
        <label><span class="muted">Approval request (shown after Ask to publish)</span><input id="benchPubApproval" /></label>
        <button id="benchPubExecBtn" data-roles="OWNER">Publish</button>
      </div>
      <pre id="benchPubOut" class="scroll muted"></pre>
    `
    )}
    ${card("Latest comparison", comparison)}
  `;
}

function wirePublishHandlers() {
  const out = document.getElementById("benchPubOut");
  const offer = () => pickApproval(document.getElementById("benchPubApproval"), document.getElementById("benchPubAgent")?.value.trim() || "default", "Approval to publish");
  void offer();
  document.getElementById("benchPubAgent")?.addEventListener("change", offer);
  document.getElementById("benchPubReqBtn")?.addEventListener("click", async () => {
    try {
      const payload = {
        agentId: document.getElementById("benchPubAgent")?.value || "",
        file: document.getElementById("benchPubFile")?.value || "",
        registryDir: document.getElementById("benchPubRegDir")?.value || "",
        registryKeyPath: document.getElementById("benchPubRegKey")?.value || "",
        explicitOwnerAck: Boolean(document.getElementById("benchPubAck")?.checked)
      };
      const result = await requestBenchPublish(apiPost, payload);
      showResult(out, result);
    } catch (error) {
      out.textContent = String(error);
    }
  });
  document.getElementById("benchPubExecBtn")?.addEventListener("click", async () => {
    try {
      const approvalRequestId = document.getElementById("benchPubApproval")?.value || "";
      const result = await executeBenchPublish(apiPost, { approvalRequestId });
      showResult(out, result);
    } catch (error) {
      out.textContent = String(error);
    }
  });
}

async function main() {
  const app = document.getElementById("app");
  installClaimStrip(document.body.dataset.page, onClaims);
  const data = await loadData();
  render(app, data);
  applyRoleGates(app);
  wirePublishHandlers();
}

void startTool(main);
