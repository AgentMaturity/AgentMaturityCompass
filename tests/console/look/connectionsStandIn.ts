import type { Answers } from "./standIn.js";

const bare = (body: unknown) => ({ status: 200, body });
const ok = (data: unknown) => bare({ ok: true, data });
const provider = "codex";

export const answer: NonNullable<Answers["instead"]> = (path, method) => {
  if (path === "/integrations/status") return bare({
    codingHookProviders: [{ provider, label: "Codex", control: false, qualifiedVersions: [] }],
    signature: { valid: true }, status: {
      channels: [{ id: "ops", type: "teams", enabled: true, routedEvents: ["INCIDENT_CLOSED"] }],
      queueStats: { pending: 0, delivered: 0, deadLetter: 0, oldestPendingTs: null, newestDeadLetterTs: null },
      recentDeliveries: [], unresolvedDeadLetters: [], queueDeadLetters: []
    }
  });
  if (path === "/api/v1/watch/hooks/codex/health") return ok({ schemaVersion: "2026-07-13", provider, mode: null, failClosed: false, derivedDiagnostic: true, recorded: false, proofEligible: false, agentId: null, status: "not_installed",
    installation: { state: "not-installed", configOwned: false, manifestValid: false, leaseValid: false, expiresAt: null }, evidence: { lastEvent: null, state: "missing", eventCount: 0 },
    reasonCodes: ["HOOK_NOT_INSTALLED"], repairCommands: [] });
  if (path === "/api/v1/about-you") return ok({ order: [], work: {}, companies: [], hiddenFrom: [], on: true, allowed: true });
  if (path === "/api/v1/usage") return ok({ known: true, total: { requests: 0, usd: null, estimate: false, unknownRequests: 0 }, day: [], company: [], model: [],
    agent: [], pairs: [], leftOut: 0, window: { dayBasis: "local", since: new Date(new Date().setDate(1)).toISOString(), until: new Date().toISOString() } });
  if (path === "/toolhub/tools") return bare({ integrity: { status: "trusted", reasonCodes: [] }, groups: [] });
  if (path === "/integrations/test" && method === "POST") return bare({ dispatched: [{ channelId: "ops" }], queued: [], skipped: [] });
  return false;
};
