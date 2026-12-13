import { showResult } from "./pageKit.js";
import { recordRows } from "./pageKit.js";
import { apiGet, apiPost, applyRoleGates, onClaims, showSignIn, whoami } from "./api.js";
import { installClaimStrip } from "./components/claimBadge.js";
import { benchCard } from "./components/benchCard.js";
import { requestBenchPublish, executeBenchPublish } from "./components/benchPublishFlow.js";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function card(title, body) {
  return `<section class="card"><h3>${esc(title)}</h3>${body}</section>`;
}

async function loadData() {
  const [exportsRes, importsRes, comparisonRes] = await Promise.all([
    apiGet("/bench/exports").catch(() => ({ exports: [] })),
    apiGet("/bench/imports").catch(() => ({ imports: [] })),
    apiGet("/bench/comparison/latest").catch(() => ({ latest: null, exists: false }))
  ]);
  return {
    exports: Array.isArray(exportsRes.exports) ? exportsRes.exports : [],
    imports: Array.isArray(importsRes.imports) ? importsRes.imports : [],
    latestComparison: comparisonRes.latest ?? null
  };
}

function render(root, data) {
  const exported = data.exports.map((row) => benchCard(row)).join("");
  const imported = data.imports.map((row) => benchCard(row)).join("");
  const comparison = data.latestComparison ? `${recordRows(data.latestComparison)}` : `<p class="muted">No comparison yet.</p>`;
  root.innerHTML = `
    ${card("Exports", exported || `<p class="muted">No local exports. <a href="./agent">Run a score</a> before exporting a benchmark.</p>`)}
    ${card("Imports", imported || `<p class="muted">No imported benches.</p>`)}
    ${card(
      "Publish",
      `
      <div class="row wrap">
        <label><span class="muted">Agent</span><input id="benchPubAgent" placeholder="default" /></label>
        <label><span class="muted">Benchmark file</span><input id="benchPubFile" placeholder="path/to/file.amcbench" /></label>
        <label><span class="muted">Registry folder</span><input id="benchPubRegDir" /></label>
        <label><span class="muted">Registry key file</span><input id="benchPubRegKey" /></label>
      </div>
      <div class="row wrap">
        <label class="check-row"><input id="benchPubAck" type="checkbox" /> I understand that publishing cannot be undone</label>
        <button id="benchPubReqBtn" data-roles="OWNER">Request publish</button>
      </div>
      <div class="row wrap">
        <label><span class="muted">Approval request (shown after Request publish)</span><input id="benchPubApproval" /></label>
        <button id="benchPubExecBtn" data-roles="OWNER">Publish</button>
      </div>
      <pre id="benchPubOut" class="scroll muted"></pre>
    `
    )}
    ${card("Latest Comparison", comparison)}
  `;
}

function wirePublishHandlers() {
  const out = document.getElementById("benchPubOut");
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
  const status = document.getElementById("status");
  const app = document.getElementById("app");
  const me = await whoami().catch(() => null);
  if (!me) {
    showSignIn(status);
    return;
  }
  status.textContent = `Signed in as ${me.username ?? me.userId ?? "user"}`;
  const data = await loadData();
  render(app, data);
  applyRoleGates(app);
  wirePublishHandlers();
}

installClaimStrip(document.body.dataset.page, onClaims);
void main();
