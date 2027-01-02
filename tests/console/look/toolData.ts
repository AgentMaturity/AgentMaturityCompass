// Reads made on a first visit. The app.js pages also have the assessment banner.
const approvals = "/approvals/requests?agentId=default&status=QUORUM_MET";
export const tools = {
  ops: ["/readyz", "/ops/retention/status", "/ops/maintenance/stats", "/ops/backup/status"],
  trust: ["/trust/status"],
  signatures: ["/api/v1/console/esign"],
  budgets: ["/budgets?agentId=default"],
  leases: ["/leases/status", "/leases"],
  industrypacks: ["/industry-packs/list"],
  benchmarks: ["/bench/exports", "/bench/imports", "/bench/comparison/latest", approvals],
  assurance: ["/api/v1/surfaces/shield?agentId=default", "/assurance/policy", "/assurance/runs?agentId=default", "/assurance/cert/latest", "/assurance/waiver/status",
    "/status", "/shield/exploit-confirmation/scopes", "/shield/exploit-confirmation/proofs"],
  audit: ["/status", "/audit/policy", "/audit/map/active", "/audit/binders"],
  standard: ["/standard/schemas", "/status"],
  compass: [
    "/diagnostic/auto-answer?agentId=default&empty=ok",
    "/forecast/latest?scope=agent&targetId=default",
    "/forecast/scheduler/status",
    "/diagnostic/render?agentId=default"
  ],
  diagnosticView: ["/diagnostic/render?agentId=default", "/diagnostic/auto-answer?agentId=default&empty=ok"],
  evidenceDrilldown: [],
  contextGraph: ["/cgx/graph/latest?scope=agent&targetId=default", "/cgx/pack/latest?agentId=default", "/cgx/verify"],
  assuranceRun: ["/assurance/runs"],
  assuranceCert: ["/assurance/cert/latest"],
  auditRequests: ["/audit/requests", "/audit/map/active"],
  advisories: ["/advisories?scope=agent&targetId=default"],
  validation: ["/api/v1/console/validation/packages"],
  monitoring: ["/api/v1/console/monitoring/agents/default"],
  compliance: [
    "/compliance/verify",
    "/compliance/report?agentId=default&framework=SOC2&window=14d",
    "/compliance/fleet?framework=SOC2&window=14d&windowEndTs=1000"
  ],
  transparency: [
    "/transparency/verify",
    "/transparency/raw?n=100",
    "/transparency/merkle/verify",
    "/transparency/merkle/root"
  ],
  passport: ["/api/v1/surfaces/passport?agentId=default", "/status", "/passport/exports", "/passport/cache/latest?scope=agent&id=default", "/agents"],
  drift: ["/agents/default/status", "/api/v1/drift/alerts/verify"],
  experiments: [
    "/experiments/list?agentId=default",
    "/experiments/history?agentId=default",
    "/experiments/optimizers?agentId=default&limit=5"
  ],
  outcomes: [
    "/outcomes/verify?agentId=default",
    "/outcomes/report?agentId=default&window=14d",
    "/outcomes/history?agentId=default&limit=12"
  ],
  governor: ["/api/v1/governor/outcomes?agentId=default"],
  policypacks: [
    "/policy-packs/list",
    "/api/v1/policy/scope-templates",
    "/api/v1/policy/action/evidence-logic?actionClass=DEPLOY"
  ],
  firewall: ["/api/v1/firewall/status", "/api/v1/firewall/events?limit=20", "/api/v1/policy/settings"],
  toolhub: ["/toolhub/tools", "/toolhub/pending-intents"],
  plugins: [],
  workorders: ["/agents/default/status"],
  runtime: [
    "/api/v1/runtime/status?agentId=default",
    "/api/v1/runtime/runs?agentId=default&limit=20",
    "/api/v1/runtime/tool-rates?agentId=default&window=24h",
    "/api/v1/evidence/sessions?agentId=default&limit=50",
    "/api/v1/evidence/sessions?agentId=default&limit=10"
  ],
  northstar: ["/prompt/policy", "/prompt/status", "/prompt/scheduler", "/prompt/pack/diff?agentId=default"],
  "operator-inbox": ["/api/v1/operator/inbox"],
  "operator-plan": ["/api/v1/operator/plans", approvals],
  "review-packet": ["/api/v1/operator/review-timing/status", "/api/v1/operator/plans"],
  forecast: ["/forecast/latest?scope=workspace", "/advisories?scope=workspace"],
  forecastAgent: ["/forecast/latest?scope=agent&targetId=default", "/advisories?scope=agent&targetId=default"],
  forecastNode: ["/forecast/latest?scope=node&targetId=enterprise", "/advisories?scope=node&targetId=enterprise"],
  portfolioForecast: ["/forecast/latest?scope=workspace"],
  value: ["/value/snapshot/latest?scope=workspace&id=workspace&empty=ok"],
  valueAgent: ["/value/snapshot/latest?scope=agent&id=default&empty=ok", "/value/snapshot/latest?scope=workspace&id=workspace&empty=ok"],
  valueKpis: [
    "/value/snapshot/latest?scope=agent&id=default&empty=ok",
    "/value/contracts?scope=agent&id=default&empty=ok"
  ],
  mechanic: ["/mechanic/gap?scope=workspace&empty=ok", "/forecast/scheduler/status", "/readyz"],
  equalizer: ["/mechanic/targets", "/mechanic/gap?scope=workspace&empty=ok"],
  simulator: ["/mechanic/plan/latest"],
  upgradeWizard: ["/mechanic/plan/latest"],
  evolve: ["/api/v1/console/evolve/runs"],
  harness: ["/api/v1/console/harness/agents/default", "/api/v1/evidence/sessions?agentId=default&limit=50"],
  rewind: ["/api/v1/evidence/sessions?agentId=default&limit=50"],
  benchCompare: ["/bench/comparison/latest"],
  benchPortfolio: [],
  benchRegistry: ["/bench/registries"],
  org: ["/org/scorecards/latest?empty=ok", "/org/runs", "/org/roles", "/org"],
  systemic: ["/org/scorecards/latest?empty=ok"],
  "commitments-org": ["/org"],
  compare: ["/org/scorecards/latest?empty=ok"],
  score: []
};
export type Tool = keyof typeof tools;
export const names = Object.keys(tools) as Tool[];
export const freeze = "/api/v1/fleet/freeze/status?agentId=default";
export const banner = ["/status", "/transparency/verify", "/agents/default/status", freeze];
export const facts: Record<string, unknown> = {
  "/status": { trust: { ok: true }, readOnlyMode: false },
  "/transparency/verify": { ok: true },
  "/agents/default/status": { agentId: "default", latestRun: null },
  "/api/v1/runtime/kill-switch": { ok: true, data: { active: false, kills: [], unverifiable: 0 } },
  "/api/v1/fleet/freeze/status": { ok: true, data: { agentId: "default", incidents: [], incidentIds: [] } },
  "/diagnostic/auto-answer": { empty: true },
  "/audit/requests": { requests: [] },
  "/compliance/verify": { frameworks: [{ id: "SOC2", name: "SOC 2" }], stations: [] },
  "/compliance/report": { agentId: "default", framework: "SOC2", windowEndTs: 1000, coverage: {}, categories: [] },
  "/api/v1/operator/inbox": { data: { items: [], sources: {}, expiryWindowDays: 5, evaluatedAt: "2026-12-23T12:00:00Z" } },
  "/api/v1/operator/plans": { ok: true, data: { plans: [], sources: { a4: "ok", controlJournal: "ok" } } },
  "/approvals/requests": { agentId: "default", integrity: { valid: true, reasonCodes: [] }, requests: [], totalMatched: 0, returned: 0, truncated: false },
  "/api/v1/evidence/sessions": { ok: true, data: { sessions: [], total: 0, nextCursor: null, chain: null } },
  "/api/v1/console/harness/agents/default": { ok: true, data: { agentId: "default", workspaceDigest: "a".repeat(64),
    record: { schema: "amc.harness-record/v1", agentId: "default", run: null, workspace: {
      amcVersion: "1.2.0", folderTrust: { trusted: true }, instructionFiles: [], hooks: { active: false, status: "absent", trustMark: null },
      skills: [], toolsConfig: { sha256: null, signed: false }, actionPolicy: null, approvalPolicy: null, budgets: null, compiledPolicy: null,
      managedFloor: { state: "none", policyId: null, rulesSha256: null }, mcpServers: [], subagents: "b".repeat(64), agentResources: "c".repeat(64), sandbox: "confined"
    } } } },
  "/api/v1/operator/review-timing/status": { data: { enabled: false } },
  "/value/snapshot/latest": { empty: true, code: "NO_SNAPSHOT" },
  "/mechanic/gap": { empty: true },
  "/readyz": { status: "READY" },
  "/ops/retention/status": { total: 1 },
  "/ops/maintenance/stats": { dbSizeBytes: 200 },
  "/ops/backup/status": { warning: true, lastBackupTs: null },
  "/api/v1/console/esign": { ok: true, data: { records: [], orphans: [], policy: "absent", status: "verified" } },
  "/api/v1/policy/settings": { data: { files: [], settings: [] } },
  "/trust/status": { signature: { valid: true }, trust: { ok: true, mode: "LOCAL" }, notaryLogTail: { entries: [], ok: true } },
  "/budgets": { agentId: "default", config: { budgets: { perAgent: { default: { daily: { maxLlmRequests: 500 }, perMinute: {} } } } } },
  "/leases": { leases: [], asOf: 1000, complete: false, message: "AMC cannot list every older pass." },
  "/leases/status": { revocationSignatureValid: true, revokedLeaseCount: 0, textDestinations: [] },
  "/industry-packs/list": { packs: [{ name: "Clinic <b>", packId: "clinic", domain: "health", questionCount: 1 }] },
  "/bench/exports": { exports: [] }, "/bench/imports": { imports: [] }, "/bench/comparison/latest": { exists: false, latest: null },
  "/assurance/policy": { signature: { valid: true } }, "/assurance/runs": { runs: [], agentId: "default" },
  "/assurance/cert/latest": { latest: null }, "/assurance/waiver/status": { active: null },
  "/shield/exploit-confirmation/scopes": { scopes: [] }, "/shield/exploit-confirmation/proofs": { proofs: [] },
  "/audit/policy": { signature: { valid: true } }, "/audit/map/active": { map: { auditMap: { controlFamilies: [] } }, signatures: { active: { valid: true } } },
  "/audit/binders": { cache: { workspace: null } },
  "/standard/schemas": { schemas: [], verify: { ok: false, errors: ["meta.json missing"] } }
};
