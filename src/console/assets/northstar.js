import { stamp } from "./home/facts.js";
import { renderPromptViewer } from "./components/promptViewer.js";
import { renderPromptStatusChip } from "./components/promptStatusChip.js";
import { renderPromptDiffViewer } from "./components/promptDiffViewer.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function pickAgent(rows, fallback) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return fallback || "default";
  }
  const hit = rows.find((row) => row && row.agentId === fallback);
  if (hit && typeof hit.agentId === "string") {
    return hit.agentId;
  }
  return typeof rows[0]?.agentId === "string" ? rows[0].agentId : (fallback || "default");
}

export async function renderNorthstarPage(params) {
  const policyRes = await params.apiGet("/prompt/policy");
  const statusRes = await params.apiGet("/prompt/status");
  const scheduler = await params.apiGet("/prompt/scheduler").catch(() => null);
  const agents = Array.isArray(statusRes?.agents) ? statusRes.agents : [];
  const agentId = pickAgent(agents, params.currentAgent());
  const hasPack = agents.some(row => row?.agentId === agentId && row.packId);
  const openai = hasPack ? await params.apiGet(`/prompt/pack/show?agentId=${encodeURIComponent(agentId)}&provider=openai&format=text`).catch(() => null) : null;
  const packJson = hasPack ? await params.apiGet(`/prompt/pack/show?agentId=${encodeURIComponent(agentId)}&provider=openai&format=json`).catch(() => null) : null;
  const diff = await params.apiGet(`/prompt/pack/diff?agentId=${encodeURIComponent(agentId)}`).catch(() => ({ status: "missing" }));

  const sigValid = policyRes?.signature?.valid === true;
  const enforcement = policyRes?.policy?.promptPolicy?.enforcement?.mode || "UNKNOWN";
  const lintFail = agents.some((row) => row?.lint === "FAIL");
  const sigFail = agents.some((row) => row?.signature === "FAIL");

  const warningLines = [];
  if (!sigValid) {
    warningLines.push("<div class='card status-bad'><strong>AMC could not verify the rules for these instructions.</strong></div>");
  }
  if (sigFail) {
    warningLines.push("<div class='card status-bad'><strong>AMC could not verify the signed instructions.</strong></div>");
  }
  if (lintFail) {
    warningLines.push("<div class='card status-bad'><strong>The instructions failed the format check.</strong></div>");
  }
  if (String(enforcement).toUpperCase() === "OFF") {
    warningLines.push("<div class='card status-bad'><strong>AMC is not enforcing these instructions</strong></div>");
  }

  const tableRows = agents
    .map((row) => {
      // The chosen agent's row is marked with the theme's own colours, so its text stays readable (C-19); ids are shortened.
      const selected = row.agentId === agentId ? ' class="selected" aria-current="true"' : "";
      const short = (value) => value ? `<code title="${escapeHtml(value)}">${escapeHtml(String(value).slice(0, 12))}…</code>` : "-";
      return `<tr${selected}>
        <td><a href="./northstar?agent=${encodeURIComponent(row.agentId)}">${escapeHtml(row.agentId)}</a></td>
        <td>${short(row.packId)}</td>
        <td>${short(row.packSha256)}</td>
        <td>${renderPromptStatusChip("Sig", row.signature || "MISSING")}</td>
        <td>${renderPromptStatusChip("Lint", row.lint || "MISSING")}</td>
        <td>${escapeHtml(row.generatedTs ? stamp(row.generatedTs) : "-")}</td>
        <td>${escapeHtml(String(row.findings ?? 0))}</td>
      </tr>`;
    })
    .join("");

  params.root.innerHTML = [
    ...warningLines,
    params.card(
      "Instructions for this agent",
      `
      <div class="row wrap">
        ${renderPromptStatusChip("Rules signature", sigValid ? "PASS" : "FAIL")}
        ${renderPromptStatusChip("Enforcement", enforcement)}
        ${renderPromptStatusChip("Scheduler", scheduler?.state?.enabled ? "ENABLED" : "DISABLED")}
      </div>
      <p class="muted">A prompt pack is the signed set of instructions AMC adds to your agent's model calls, built from what AMC knows about the agent.</p>
      <div class="row">
        <button id="promptBuildNow" class="btn go" data-roles="OWNER,OPERATOR">Build pack for ${escapeHtml(agentId)}</button>
      </div>
      <div class="scroll"><table>
        <thead>
          <tr><th>Agent</th><th>Pack ID</th><th>File fingerprint</th><th>Signature</th><th>Checks</th><th>Generated</th><th>Findings</th></tr>
        </thead>
        <tbody>${tableRows || "<tr><td colspan='7' class='muted'>Build the instructions to see their signature and date here.</td></tr>"}</tbody>
      </table></div>
      `
    ),
    params.card(
      "Current instructions",
      renderPromptViewer({
        provider: "openai",
        systemText: openai?.value ?? "",
        allowlists: packJson?.value?.allowlists ?? {},
        recurrence: packJson?.value?.northstar?.recurrence ?? {}
      })
    ),
    params.card("Changes to the instructions", renderPromptDiffViewer(diff))
  ].join("");

  params.onAction(document.getElementById("promptBuildNow"), "click", async () => {
    const out = await params.apiPost("/prompt/pack/build", {
      agentId
    });
    await renderNorthstarPage(params);
    const done = document.getElementById("promptBuildNow");
    done?.insertAdjacentHTML("afterend", `<p class="status-ok" role="status">Prompt pack built${out.pack?.generatedTs ? ` at ${stamp(out.pack.generatedTs)}` : ""}.</p>`);
  });
}

