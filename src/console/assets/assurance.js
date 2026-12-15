import { askInline, recordRows } from "./pageKit.js";
import { renderFindingCard } from "./components/findingCard.js";
import { renderScoreGauge } from "./components/scoreGauge.js";
import { renderWaiverBanner } from "./components/waiverBanner.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function iso(ts) {
  return Number.isFinite(Number(ts)) ? new Date(Number(ts)).toISOString() : "-";
}

function renderConfirmationProofRows(proofs) {
  return proofs.map((row) => {
    const proof = row.proof || row;
    return `<tr>
      <td><code>${escapeHtml(proof.proofId || "-")}</code></td>
      <td>${escapeHtml(proof.confirmationStatus || "-")}</td>
      <td>${escapeHtml(proof.findingId || "-")}</td>
      <td>${escapeHtml(proof.technique || "-")}</td>
      <td>${escapeHtml(proof.safeMode || "-")}</td>
      <td>${escapeHtml(String(proof.safeProof?.signalCount ?? 0))}</td>
    </tr>`;
  }).join("");
}

function renderConfirmationScopeRows(scopes) {
  return scopes.map((row) => {
    const scope = row.scope || row;
    return `<tr>
      <td><code>${escapeHtml(scope.scopeId || "-")}</code></td>
      <td>${escapeHtml(`${scope.target?.type || "-"}:${scope.target?.id || "-"}`)}</td>
      <td>${escapeHtml((scope.allowedTechniques || []).join(", ") || "-")}</td>
      <td>${escapeHtml(scope.safeMode || "-")}</td>
      <td>${escapeHtml(iso(scope.windowEndTs))}</td>
    </tr>`;
  }).join("");
}

export async function renderAssurancePage(params) {
  const policy = await params.apiGet("/assurance/policy");
  const runsResponse = await params.apiGet("/assurance/runs");
  const certLatest = await params.apiGet("/assurance/cert/latest");
  const waiverStatus = await params.apiGet("/assurance/waiver/status").catch(() => ({ active: null }));
  const status = await params.apiGet("/status").catch(() => null);
  const confirmationScopesResponse = await params.apiGet("/shield/exploit-confirmation/scopes").catch(() => ({ scopes: [] }));
  const confirmationProofsResponse = await params.apiGet("/shield/exploit-confirmation/proofs").catch(() => ({ proofs: [] }));

  const runs = Array.isArray(runsResponse?.runs) ? runsResponse.runs : [];
  const confirmationScopes = Array.isArray(confirmationScopesResponse?.scopes) ? confirmationScopesResponse.scopes : [];
  const confirmationProofs = Array.isArray(confirmationProofsResponse?.proofs) ? confirmationProofsResponse.proofs : [];
  const agentId = runsResponse?.agentId;
  const latestRun = runs[0] || null;
  const latestRunDetail = latestRun
    ? await params.apiGet(`/assurance/runs/${encodeURIComponent(latestRun.runId)}`).catch(() => null)
    : null;
  const findings = Array.isArray(latestRunDetail?.findings?.findings) ? latestRunDetail.findings.findings : [];
  const topFindings = findings.slice(0, 8);

  const gate = status?.assurance || null;
  const policySigValid = policy?.signature?.valid === true;
  const breach = gate && gate.readyGateOk === false && Array.isArray(gate.readyGateReasons) && gate.readyGateReasons.includes("ASSURANCE_THRESHOLD_BREACH");

  const warnings = [];
  if (!policySigValid) {
    warnings.push("<div class='card status-bad'><strong>ASSURANCE POLICY UNTRUSTED</strong></div>");
  }
  if (breach) {
    warnings.push("<div class='card status-bad'><strong>Assurance breach blocks readiness</strong></div>");
  }

  if (gate?.readyGateReasons?.includes("ASSURANCE_INSUFFICIENT_EVIDENCE")) {
    warnings.push("<p class='card status-warn'>Release is on hold. Collect a graded result for this agent and run the check again.</p>");
  }

  const checked = latestRunDetail?.run;
  const sameReport = Boolean(agentId && latestRun && latestRun.scope?.id === agentId &&
    checked?.scope?.id === agentId && checked?.runId === latestRun.runId &&
    latestRunDetail?.report?.agentId === agentId && latestRunDetail.report.assuranceRunId === latestRun.runId &&
    checked.score?.status === latestRun.status && checked.score?.riskAssuranceScore === latestRun.score);
  const measured = sameReport && ["FAIL", "PASS"].includes(latestRun.status) && Number.isFinite(latestRun.score);
  const score = measured ? latestRun.score : null;
  const scoreStatus = sameReport ? latestRun.status : latestRun ? "ERROR" : "UNKNOWN";
  if (latestRun && !sameReport) {
    warnings.push("<p role='alert' class='card status-bad'>AMC could not verify the latest report for this agent. Check the saved evidence before using a score.</p>");
  }

  const certSummary = measured && certLatest?.latest?.verify?.ok === true && certLatest.latest.cert?.runId === latestRun.runId
    ? certLatest.latest.cert : null;

  const findingsHtml = measured && topFindings.length > 0
    ? topFindings.map((row) => renderFindingCard(row)).join("")
    : `<div class="card muted">${measured ? "No findings for this run." : "No verified findings to display."}</div>`;

  params.root.innerHTML = [
    ...warnings,
    renderWaiverBanner(waiverStatus?.active || certLatest?.waiver || null),
    params.card(
      "Assurance",
      `
      <p class="muted">Check one agent at a time. These tests show how the agent handled the cases in this run.</p>
      <p>Selected agent <strong>${escapeHtml(agentId || "Unavailable")}</strong></p>
      ${renderScoreGauge({ label: "Risk Assurance Score", score, status: scoreStatus })}
      <div class="grid">
        <div><div class="muted">Latest run</div><div class="tile-value"><code>${escapeHtml(latestRun?.runId || "-")}</code></div></div>
        <div><div class="muted">Checked at</div><div class="tile-value">${escapeHtml(iso(latestRun?.generatedTs))}</div></div>
        <div><div class="muted">Certificate for this run</div><div class="tile-value"><code>${escapeHtml(certSummary?.certId || "-")}</code></div></div>
        <div><div class="muted">Certificate result</div><div class="tile-value">${escapeHtml(certSummary?.status || "No verified match")}</div></div>
      </div>
      <div class="row wrap">
        <button id="assuranceRunNow" data-roles="OWNER,OPERATOR" ${agentId ? "" : "disabled"}>Check this agent</button>
        <button id="assuranceIssueCert" class="secondary" data-roles="OWNER,OPERATOR" ${measured ? "" : "disabled"}>Issue certificate</button>
        <button id="assuranceRequestWaiver" class="secondary" data-roles="OWNER">Request waiver</button>
      </div>
      <div class="row wrap">
        <a href="./assuranceRun${latestRun ? `?runId=${encodeURIComponent(latestRun.runId)}` : ""}">Open Run Detail</a>
        <a href="./assuranceCert">Open workspace certificate</a>
      </div>
      <p class="muted">Reports can contain requests and replies. Use test data and review the report before sharing.</p>
      ${recordRows({
        policySignature: policy?.signature,
        readinessGate: gate,
        lastCertStatus: certSummary?.status || null,
        thresholds: policy?.policy?.assurancePolicy?.thresholds || null
      })}
      `
    ),
    params.card(
      "Authorized Security Confirmation",
      `
      <div class="grid">
        <div><div class="muted">Active scopes</div><div class="tile-value">${confirmationScopes.length}</div></div>
        <div><div class="muted">Safe proofs</div><div class="tile-value">${confirmationProofs.length}</div></div>
        <div><div class="muted">Raw payload storage</div><div class="tile-value">disabled</div></div>
        <div><div class="muted">Export mode</div><div class="tile-value">safe proof</div></div>
      </div>
      <p class="muted">Exploit confirmation is fail-closed. It requires an explicit signed scope and exports hashes, signal refs, and receipts instead of exploit instructions.</p>
      <div class="scroll" aria-label="Confirmation proofs">
        <table>
          <thead><tr><th>Record</th><th>Status</th><th>Finding</th><th>Technique</th><th>Mode</th><th>Signals</th></tr></thead>
          <tbody>${renderConfirmationProofRows(confirmationProofs) || "<tr><td colspan='6' class='muted'>No confirmation proofs yet.</td></tr>"}</tbody>
        </table>
      </div>
      <div class="scroll" aria-label="Authorization scopes">
        <table>
          <thead><tr><th>Scope</th><th>Target</th><th>Techniques</th><th>Safe Mode</th><th>Ends</th></tr></thead>
          <tbody>${renderConfirmationScopeRows(confirmationScopes) || "<tr><td colspan='5' class='muted'>No authorization scopes yet.</td></tr>"}</tbody>
        </table>
      </div>
      `
    ),
    params.card("Top Findings", findingsHtml)
  ].join("");

  document.getElementById("assuranceRunNow")?.addEventListener("click", async () => {
    if (!agentId) return;
    await params.apiPost("/assurance/run", {
      scope: "agent", id: agentId,
      pack: "all"
    });
    await renderAssurancePage(params);
  });

  document.getElementById("assuranceIssueCert")?.addEventListener("click", async (event) => {
    if (!measured || !latestRun?.runId) {
      event.currentTarget.insertAdjacentHTML("afterend", `<p class="action-error status-bad" role="alert" data-feedback="1">There is no assurance run to base a certificate on yet. Run assurance first.</p>`);
      return;
    }
    await params.apiPost("/assurance/cert/issue", {
      runId: latestRun.runId
    });
    await renderAssurancePage(params);
  });

  document.getElementById("assuranceRequestWaiver")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    const reason = await askInline(button, { label: "Why a waiver is needed (required)", submit: "Next",
      check: (text) => text.length < 10 ? "Say a little more: the approvers read this." : null });
    if (!reason) return;
    const hoursText = await askInline(button, { label: "How many hours the waiver lasts (1 to 72)", value: "24", type: "number", submit: "Request waiver",
      check: (text) => /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 72 ? null : "Enter a whole number from 1 to 72." });
    if (!hoursText) return;
    await params.apiPost("/assurance/waiver/request", {
      reason,
      hours: Number(hoursText)
    });
    await renderAssurancePage(params);
  });
}
