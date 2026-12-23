// Reads made on a first visit. The app.js pages also have the assessment banner.
export const tools = {
  ops: ["/readyz", "/ops/retention/status", "/ops/maintenance/stats", "/ops/backup/status"],
  trust: ["/trust/status"],
  signatures: ["/api/v1/console/esign"],
  budgets: ["/budgets?agentId=default"],
  leases: ["/leases/status"],
  industrypacks: ["/industry-packs/list"],
  benchmarks: ["/bench/exports", "/bench/imports", "/bench/comparison/latest"],
  assurance: ["/assurance/policy", "/assurance/runs", "/assurance/cert/latest", "/assurance/waiver/status",
    "/status", "/shield/exploit-confirmation/scopes", "/shield/exploit-confirmation/proofs"],
  audit: ["/status", "/audit/policy", "/audit/map/active", "/audit/binders"],
  standard: ["/standard/schemas", "/status"]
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
  "/readyz": { status: "READY" },
  "/ops/retention/status": { total: 1 },
  "/ops/maintenance/stats": { dbSizeBytes: 200 },
  "/ops/backup/status": { warning: true, lastBackupTs: null },
  "/api/v1/console/esign": { ok: true, data: { records: [], orphans: [], policy: "absent", status: "verified" } },
  "/trust/status": { signature: { valid: true }, trust: { ok: true, mode: "LOCAL" }, notaryLogTail: { entries: [], ok: true } },
  "/budgets": { agentId: "default", config: { budgets: { perAgent: { default: { daily: { maxLlmRequests: 500 }, perMinute: {} } } } } },
  "/leases/status": { revocationSignatureValid: true, revokedLeaseCount: 0, textDestinations: [] },
  "/industry-packs/list": { packs: [{ name: "Clinic <b>", packId: "clinic", domain: "health", questionCount: 1 }] },
  "/bench/exports": { exports: [] }, "/bench/imports": { imports: [] }, "/bench/comparison/latest": { exists: false, latest: null },
  "/assurance/policy": { signature: { valid: true } }, "/assurance/runs": { runs: [], agentId: "default" },
  "/assurance/cert/latest": { latest: null }, "/assurance/waiver/status": { active: null },
  "/shield/exploit-confirmation/scopes": { scopes: [] }, "/shield/exploit-confirmation/proofs": { proofs: [] },
  "/audit/policy": { signature: { valid: true } }, "/audit/map/active": { signatures: { active: { valid: true } } },
  "/audit/binders": { cache: { workspace: null } },
  "/standard/schemas": { schemas: [], verify: { ok: false, errors: ["meta.json missing"] } }
};
