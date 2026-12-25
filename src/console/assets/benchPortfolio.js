import { stamp } from "./home/facts.js";
import { startTool } from "./look/tool.js";
import { card, recordDetails } from "./pageKit.js";
import { apiGet, onClaims } from "./api.js";
import { loadBenchPortfolio } from "./hostPortfolio.js";
import { installClaimStrip } from "./components/claimBadge.js";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function row(item) {
  const bench = item?.bench ?? {};
  return `
    <tr>
      <td>${esc(item.workspaceId)}</td>
      <td>${bench.hasComparison ? "Yes" : "No"}</td>
      <td>${bench.latestGeneratedTs ? stamp(bench.latestGeneratedTs) : "None yet"}</td>
      <td>${bench.importsCount ?? 0}</td>
      <td>${bench.warningsCount ?? 0}</td>
      <td>${bench.populationCount ?? 0}</td>
    </tr>
  `;
}

async function main() {
  const app = document.getElementById("app");
  const portfolio = await loadBenchPortfolio(apiGet);
  const rows = (portfolio.rows || []).map((item) => row(item)).join("");
  app.innerHTML = `
    ${card(
      "Benchmark portfolio",
      `
      <table>
        <thead>
          <tr>
            <th>Workspace</th>
            <th>Comparison available</th>
            <th>Latest</th>
            <th>Imports</th>
            <th>Warnings</th>
            <th>Comparison group</th>
          </tr>
        </thead>
        <tbody>${rows || `<tr><td colspan="6" class="muted">No workspace data. <a href="./benchmarks">Check imported benchmarks</a> first.</td></tr>`}</tbody>
      </table>
      `
    )}
    ${card("The full record", recordDetails(portfolio))}
  `;
}

installClaimStrip(document.body.dataset.page, onClaims);
void startTool(main);
