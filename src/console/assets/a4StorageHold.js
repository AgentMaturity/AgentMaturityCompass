import { stageCards } from "./a4Cards.js";
import { esc } from "./a4Html.js";
import { itemLine, sayCode, STAGE_PLAIN, STEP_PLAIN } from "./a4Plain.js";
import { STAGES } from "./a4View.js";

const STORAGE_REFUSAL = "AMC_RESIDENCY_EGRESS_BLOCKED";
export const isA4StorageHold = (error) => error?.status === 403 && error?.code === STORAGE_REFUSAL;

/** Only the three project diagnostics are retried; no card read or write is part of this view. */
export async function readA4StorageHold(request, projectId, stage, error) {
  if (!isA4StorageHold(error)) throw error;
  const path = `/api/v1/a4/projects/${encodeURIComponent(projectId)}`;
  const stageQuery = STAGES.includes(stage) ? `?stage=${stage}` : "";
  const signal = AbortSignal.timeout(10_000);
  const [project, readiness, verification] = await Promise.all([
    request(path, { signal }), request(`${path}/readiness${stageQuery}`, { signal }), request(`${path}/verify`, { signal })
  ]);
  return render(project, readiness, verification, error);
}

function render(project, readiness, verification, error) {
  const { report, boundary } = verification;
  const stage = readiness.stage ?? project.stage;
  const items = readiness.items.filter((item) => !["READY", "COMPLETE"].includes(item.status));
  const unavailable = [...new Set([...stageCards(stage).map((card) => card.title), "Revision history", "Approvals", "Members", "Comments", "Evidence", "Live updates"])];
  const integrity = report.integrity;
  return `<section class="card" role="status" aria-labelledby="a4StorageHold">
      <h2 id="a4StorageHold">Storage hold: read-only</h2>
      <p>You can inspect this project. Saving changes, approving requests and running Build are blocked until storage admission is restored.</p>
      <p class="status-bad">${esc(error.message)} <code>${STORAGE_REFUSAL}</code></p>
    </section>
    <section class="card" aria-labelledby="a4HoldProject">
      <h3 id="a4HoldProject">${esc(project.name)}</h3>
      <p>${esc(STAGE_PLAIN[project.stage] ?? project.stage)} · ${esc(STEP_PLAIN[project.step] ?? project.step)} · Version ${esc(project.revisionNo)}</p>
      <p class="muted">Agent <code>${esc(project.agentId)}</code> · Project <code>${esc(project.projectId)}</code></p>
    </section>
    <section class="card" aria-labelledby="a4HoldReadiness">
      <h3 id="a4HoldReadiness">Readiness</h3>
      <p>${esc(STAGE_PLAIN[stage] ?? stage)}: ${sayCode("readinessStatus", readiness.status)}</p>
      <p class="muted">${esc(readiness.claimBoundary)}</p>
      ${items.length ? `<details><summary>Open readiness requirements (${items.length})</summary><ul>${items.map((item) => `<li>${itemLine(item, false)}</li>`).join("")}</ul></details>` : "<p>No open readiness requirements were reported.</p>"}
    </section>
    <section class="card" aria-labelledby="a4HoldIntegrity">
      <h3 id="a4HoldIntegrity">Integrity report</h3>
      <p>Local integrity: <code>${esc(integrity.status)}</code>. This view does not establish Postgres mirror parity.</p>
      <p class="muted">${esc(boundary)}</p>
      ${integrity.errors.length ? `<ul>${integrity.errors.map((message) => `<li>${esc(message)}</li>`).join("")}</ul>` : ""}
    </section>
    <section class="card" aria-labelledby="a4HoldUnavailable">
      <h3 id="a4HoldUnavailable">Unavailable during the storage hold</h3>
      <p>${unavailable.map(esc).join(", ")}.</p>
      <button type="button" disabled aria-describedby="a4HoldUnavailable">Build</button>
      <p class="muted">If the active catalog changed, open <a href="./a4">Agent projects</a> to check for a reviewed update. Reload this page after storage admission is restored.</p>
    </section>`;
}
