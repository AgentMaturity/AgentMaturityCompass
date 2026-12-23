import { controlPaths, operators, owners, readers, type Control } from "./controlOpenapi.js";
import {
  choice, docs, document, invalid, locked, maybe, paths, reportReaders, rows, signature, snapshotWarning
} from "./controlSchemas.js";
import { flag, integer, number, object, stringList, text } from "./protectedOpenapi.js";

const requiredText = { ...text, minLength: 1 };
const advisory = object({ advisoryId: text, scope: document, severity: choice("WARN", "INFO", "CRITICAL"), category: text });
const apply = object({ config: document }, ["config"]);
const counts = { benchmarkCount: integer, certCount: integer, bomCount: integer, pluginCount: integer };
const delivery = object({ dispatched: docs, queued: docs, skipped: stringList });
const studioAudit = { studioAuditEventId: text, studioAuditReceiptId: text };
const request = object({ requestId: text, approvalRequestId: text, intentId: text, pluginId: text, version: text,
  riskCategory: choice("LOW", "MEDIUM", "HIGH", "CRITICAL") });

const monitoring: Control[] = [
  { method: "GET", path: "/advisories", access: readers, summary: "List advisories for a workspace, agent or node",
    query: { scope: choice("workspace", "agent", "node"), targetId: text }, data: object({ advisories: rows(advisory) }) },
  { method: "POST", path: "/advisories/{advisoryId}/ack", access: operators, summary: "Record that you reviewed an advisory",
    body: object({ note: { ...text, default: "acknowledged" } }), bodyOptional: true, data: object({ advisory, auditEventId: text }) },
  { method: "GET", path: "/budgets", access: reportReaders, summary: "Read spending limits for an agent",
    query: { agentId: text }, data: object({ agentId: text, config: document, digest: maybe(text) }) },
  { method: "POST", path: "/budgets/apply", access: owners, summary: "Validate and sign the workspace budget",
    body: object({ config: document, expectedDigest: text }), data: object({ path: text, digest: text, auditEventId: text, changed: docs }),
    responses: { ...invalid, "409": { description: "The signed limits changed. Reload before saving." } } }
];

const connections: Control[] = [
  { method: "GET", path: "/federation/status", access: readers, summary: "Check the federation configuration and peer signatures",
    data: object({ federationSignature: signature, peers: rows(object({ peer: document, valid: flag, reason: maybe(text) })) }) },
  { method: "POST", path: "/federation/export", access: operators, summary: "Write a federation package",
    bodyOptional: true, body: object({ out: { ...text, default: ".amc/federation/outbox/latest.amcfed" } }),
    data: object({ outFile: text, manifest: document, ...counts }) },
  { method: "POST", path: "/federation/import", access: operators, summary: "Import a federation package from disk",
    body: object({ path: requiredText }, ["path"]), data: object({ sourceOrgId: text, importedPath: text, ...counts }), responses: invalid },
  { method: "GET", path: "/integrations/status", access: readers, summary: "Read delivery queues, channel status and coding connections",
    responses: { "503": { description: "AMC could not check message delivery." } },
    data: object({ placesOpen: flag, placesReason: text, noticeWarning: maybe(text), codingHookProviders: rows(object({ provider: text, label: text, control: flag, qualifiedVersions: stringList })), signature,
      status: object({ signature, deliveryJournalPath: text, queueStats: document, queueDeadLetters: docs, recentDeliveries: docs,
        unresolvedDeadLetters: docs, channels: rows(object({id:text, type:text, enabled:flag, routedEvents:stringList, lastDeliveredTs:maybe(integer),example:flag})) }) }) },
  { method: "POST", path: "/integrations/test", access: owners, summary: "Send one test to a selected channel from a direct owner session",
    body: object({ channelId: requiredText }, ["channelId"]), data: delivery, responses: { ...invalid, ...locked, "404": {description:"Unknown channel"}, "409": {description:"Unavailable channel"} } },
  { method: "POST", path: "/integrations/dispatch", access: operators, summary: "Send an agent event to configured channels",
    body: object({ eventName: requiredText, agentId: requiredText, summary: text, details: document }, ["eventName", "agentId"]),
    data: delivery, responses: invalid },
  { method: "POST", path: "/integrations/verify-receipt", access: readers, summary: "Verify the receipt for a delivery event",
    body: object({ eventId: requiredText }, ["eventId"]), data: object({ ok: flag, error: maybe(text), receiptId: maybe(text) }), responses: invalid }
];

const maintenance: Control[] = [
  { method: "GET", path: "/ops/backup/status", access: operators, summary: "Check the age of the last backup",
    data: object({ lastBackupTs: maybe(integer), backupAgeDays: maybe(number), warning: flag,
      warningThresholdDays: number, backupEventHash: maybe(text) }) },
  { method: "GET", path: "/ops/maintenance/stats", access: operators, summary: "Inspect ledger, archive and cache sizes",
    data: object({ dbSizeBytes: integer, dbPath: text, tables: document, blobs: document, archive: document, cacheBytes: integer, logsBytes: integer }) },
  { method: "GET", path: "/ops/retention/status", access: operators, summary: "Count archived and pruned records",
    data: object({ totalEvents: integer, archivedEvents: integer, prunedEvents: integer, blobRows: integer,
      prunedBlobRows: integer, segmentCount: integer, latestSegmentId: maybe(text), latestSegmentTs: maybe(integer) }) },
  { method: "POST", path: "/ops/retention/run", access: operators, summary: "Preview or run the signed retention policy",
    description: "Send dryRun set to true for a preview. Omitting the body runs the policy.",
    bodyOptional: true, body: object({ dryRun: { ...flag, default: false } }),
    data: object({ dryRun: flag, archivedEventCount: integer, prunedEventCount: integer, prunedGuardEventCount: integer,
      prunedBlobCount: integer, prunedSpillCount: integer, segmentId: maybe(text), segmentPath: maybe(text),
      manifestPath: maybe(text), manifestSha256: maybe(text), auditEventIds: stringList, transparencyHash: maybe(text), ...studioAudit }) },
  { method: "POST", path: "/ops/maintenance/vacuum", access: operators, summary: "Compact the ledger database",
    data: object({ ok: flag, lastVacuumTs: integer, ...studioAudit }) },
  { method: "POST", path: "/ops/maintenance/prune", access: operators, summary: "Remove old cache files and snapshots under the maintenance policy",
    data: object({ removedConsoleSnapshots: integer, removedTransformSnapshots: integer, removedGenericCacheFiles: integer, ...studioAudit }) }
];

const plugins: Control[] = [
  { method: "GET", path: "/plugins/registries", access: readers, summary: "Read plugin registries and check the signature",
    data: object({ config: document, signature }) },
  { method: "POST", path: "/plugins/registries/apply", access: owners, summary: "Sign and apply the plugin registry list",
    body: apply, data: object(paths), responses: locked },
  { method: "GET", path: "/plugins/registry/browse", access: readers, summary: "Search a configured plugin registry",
    query: { id: requiredText, query: text }, requiredQuery: ["id"],
    data: object({ registryId: text, registryFingerprint: text, plugins: docs }), responses: invalid },
  { method: "GET", path: "/plugins/approvals/{approvalRequestId}", access: readers, summary: "Review a plugin change and its votes",
    data: object({ pending: maybe(document), approvalRequest: maybe(document), approvalDecisions: docs }) },
  { method: "POST", path: "/plugins/install", access: owners, summary: "Request approval to install a plugin",
    body: object({ registryId: requiredText, pluginRef: requiredText, agentId: text }, ["registryId", "pluginRef"]), data: request, responses: invalid },
  { method: "POST", path: "/plugins/upgrade", access: owners, summary: "Request approval to upgrade a plugin",
    body: object({ registryId: requiredText, pluginId: requiredText, to: { ...text, default: "latest" }, agentId: text }, ["registryId", "pluginId"]),
    data: request, responses: invalid },
  { method: "POST", path: "/plugins/remove", access: owners, summary: "Request approval to remove a plugin",
    body: object({ pluginId: requiredText, agentId: text }, ["pluginId"]), data: request, responses: invalid },
  { method: "POST", path: "/plugins/execute", access: owners, summary: "Apply an approved plugin change",
    body: object({ approvalRequestId: requiredText }, ["approvalRequestId"]), responses: locked,
    data: object({ action: choice("install", "upgrade", "remove"), pluginId: text, version: maybe(text),
      installedLockPath: text, installedLockSigPath: text, transparencyHash: text,
      outcome: choice("installed-not-loaded", "restart-required"), ...snapshotWarning }) }
];

export function fleetControlOperations() {
  return { ...controlPaths("Advisories and budgets", monitoring), ...controlPaths("Connections", connections),
    ...controlPaths("Operations", maintenance), ...controlPaths("Plugin approvals", plugins) };
}
