/**
 * HP-41 provider records. For each model provider the agent used: which models actually served completed requests in
 * the window (observed in verified, signed session rows), the declared route (signed workspace configuration), and the
 * workspace's signed processor and residency registers. Register content is a workspace declaration, labelled so.
 * A provider that served requests without a matching signed record is a named gap, never omitted. No credentials,
 * headers or request content are read into the record.
 */
import { z } from "zod";
import { eventMeta } from "../claims/evidenceProvenance.js";
import { verifyHexDigest } from "../crypto/keys.js";
import { loadProcessorRegistrySnapshot, normalizeProcessorRouteBaseUrl, type ProcessorRegistrySnapshot } from "../dataflow/processorRegistry.js";
import { loadDestinationRegistrySnapshot } from "../residency/destinationRegistry.js";
import type { DestinationRegistrySnapshot } from "../residency/types.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import type { EvidenceEvent } from "../types.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { ValidationCollection, ValidationReference } from "./validationControlEvidence.js";
import type { ValidationEvidenceAuthority } from "./validationEvidenceKeys.js";

const KIND = "provider-record";
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:/@+-]{0,255}$/;
const DECLARED = "declared by the workspace" as const;
const OBSERVED = "observed in signed session evidence" as const;
const PROCESSORS_REL = ".amc/dataflow/processors.yaml";
const DESTINATIONS_REL = ".amc/residency/destinations.yaml";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(MODEL_ID);
const text = z.string().min(1).max(512);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const count = z.number().int().nonnegative();
const time = z.number().int().min(0).max(8.64e15);
const rowRef = z.strictObject({ sessionId: z.string().min(1).max(256), rowId: z.string().min(1).max(256), eventHash: digest });

const servedRoute = z.strictObject({
  model: id, endpointOrigin: z.string().max(512).nullable(), routeConfigDigest: digest.nullable(), completedRequests: count,
  firstTs: time, lastTs: time, firstRequest: rowRef, lastRequest: rowRef
});
const providerRecord = z.strictObject({
  providerId: id,
  observed: z.strictObject({ source: z.literal(OBSERVED), routes: z.array(servedRoute).max(256) }),
  declared: z.strictObject({
    source: z.literal(DECLARED),
    routes: z.array(z.strictObject({ model: id, configPath: z.string().min(1).max(1024), configSha256: digest })).max(64),
    processors: z.array(z.strictObject({ endpointOrigin: z.string().max(512), processorId: text, legalName: text,
      contracts: z.array(z.strictObject({ kind: z.enum(["BAA", "DPA", "other"]), reference: text, effective: date, expires: date.nullable() })).max(64),
      reviewDate: z.literal("not held in the signed register") })).max(64),
    residency: z.array(z.strictObject({ endpointOrigin: z.string().max(512), destinationId: text,
      jurisdiction: text.nullable(), region: text.nullable(),
      transferBasis: z.strictObject({ kind: text, reference: text, reviewedBy: text }).nullable() })).max(64)
  }),
  gaps: z.array(z.string().min(1).max(1000)).max(64)
});
const registerState = z.strictObject({ path: z.string(), state: z.enum(["verified", "missing", "invalid"]),
  digestSha256: digest.nullable(), source: z.literal(DECLARED) });
export const providerSectionSchema = z.strictObject({
  records: z.array(providerRecord).max(256),
  unattributedResponses: count,
  /** Sessions in the window whose chain did not verify: anything they served is not in the records. */
  unverifiedSessions: count,
  registers: z.strictObject({ processors: registerState, residency: registerState })
});
export type ProviderSection = z.infer<typeof providerSectionSchema>;

/** One completed model request, tied to its signed request/header row. Base URL is kept only for register matching. */
export interface ServedRequest {
  providerId: string; model: string; baseUrl: string | null; routeConfigDigest: string | null;
  ts: number; header: z.infer<typeof rowRef>;
}

/**
 * Completed responses in the verified window rows, joined to their header among the same verified session's rows (a
 * header may precede the window). Responses that cannot be tied are counted, never dropped.
 */
export function servedRequests(rows: readonly EvidenceEvent[], sessionRows: readonly EvidenceEvent[]): { served: ServedRequest[]; unattributed: number } {
  const headers = new Map(sessionRows.filter(row => row.event_type === "request/header").map(row => [row.id, row]));
  const served: ServedRequest[] = [];
  let unattributed = 0;
  for (const row of rows) {
    if (row.event_type !== "request/response") continue;
    const meta = eventMeta(row);
    if (meta.outcome !== "completed") continue;
    const headerRow = typeof meta.headerEventId === "string" ? headers.get(meta.headerEventId) : undefined;
    const header = headerRow?.session_id === row.session_id ? parseRequestHeaderMeta(headerRow.meta_json) : null;
    if (!headerRow || header === null || header.providerId !== meta.providerId || !MODEL_ID.test(header.providerId) || !MODEL_ID.test(header.model)) {
      unattributed += 1;
      continue;
    }
    const route = header.physicalRoute;
    served.push({ providerId: header.providerId, model: header.model, baseUrl: route?.baseUrl ?? null,
      routeConfigDigest: route?.routeConfigDigest ?? null, ts: row.ts,
      header: { sessionId: headerRow.session_id, rowId: headerRow.id, eventHash: headerRow.event_hash } });
  }
  return { served, unattributed };
}

const originOf = (baseUrl: string | null): string | null => {
  try { return baseUrl === null ? null : new URL(baseUrl).origin; } catch { return null; }
};

/** The registers' loaders accept the auditor key history; a package also requires the captured configuration key. */
function pinnedSnapshot<T extends ProcessorRegistrySnapshot | DestinationRegistrySnapshot>(
  workspace: string, rel: string, snapshot: T, authority: ValidationEvidenceAuthority): T | { state: "invalid" } {
  if (snapshot.state !== "verified") return snapshot;
  try {
    const sig = JSON.parse(readContainedOrNull(workspace, `${rel}.sig`, 16_384)?.toString("utf8") ?? "null") as { digestSha256?: unknown; signature?: unknown } | null;
    if (sig?.digestSha256 === snapshot.digestSha256 && typeof sig.signature === "string" &&
      verifyHexDigest(snapshot.digestSha256, sig.signature, authority.publicKey("config-signature"))) return snapshot;
  } catch { /* refused below */ }
  return { state: "invalid" };
}

function register(path: string, snapshot: { state: string; digestSha256?: string }) {
  return { path, state: snapshot.state as "verified" | "missing" | "invalid",
    digestSha256: snapshot.state === "verified" ? snapshot.digestSha256 ?? null : null, source: DECLARED };
}

function hostMatches(host: string, pattern: string): boolean {
  return pattern.startsWith("*.") ? host !== pattern.slice(2) && host.endsWith(`.${pattern.slice(2)}`) : host === pattern;
}

function groupRoutes(served: readonly ServedRequest[]): z.infer<typeof servedRoute>[] {
  const groups = new Map<string, ServedRequest[]>();
  for (const request of served) {
    const key = canonicalize([request.model, originOf(request.baseUrl), request.routeConfigDigest]);
    groups.set(key, [...(groups.get(key) ?? []), request]);
  }
  return [...groups.values()].map(requests => {
    const sorted = [...requests].sort((a, b) => a.ts - b.ts || (a.header.rowId < b.header.rowId ? -1 : 1));
    const first = sorted[0]!, last = sorted[sorted.length - 1]!;
    return { model: first.model, endpointOrigin: originOf(first.baseUrl), routeConfigDigest: first.routeConfigDigest,
      completedRequests: sorted.length, firstTs: first.ts, lastTs: last.ts, firstRequest: first.header, lastRequest: last.header };
  }).sort((a, b) => canonicalize([a.model, a.endpointOrigin]) < canonicalize([b.model, b.endpointOrigin]) ? -1 : 1);
}

interface Registers {
  processors: ProcessorRegistrySnapshot | { state: "invalid" };
  residency: DestinationRegistrySnapshot | { state: "invalid" };
}

function declaredFor(providerId: string, served: readonly ServedRequest[], registers: Registers, today: string) {
  const gaps: string[] = [];
  const processors: ProviderSection["records"][number]["declared"]["processors"] = [];
  const residency: ProviderSection["records"][number]["declared"]["residency"] = [];
  const baseUrls = [...new Set(served.map(request => request.baseUrl))].sort();
  for (const baseUrl of baseUrls) {
    const origin = originOf(baseUrl);
    if (baseUrl === null || origin === null) {
      gaps.push("The signed request rows do not record the endpoint, so no processor or residency record can be matched.");
      continue;
    }
    if (registers.processors.state !== "verified") {
      gaps.push(`No verified signed processor register (${PROCESSORS_REL}) holds a record for ${origin}.`);
    } else {
      const normalized = normalizeProcessorRouteBaseUrl(baseUrl);
      const binding = registers.processors.registry.bindings.find(row => row.providerId === providerId && row.baseUrl === normalized);
      const processor = binding && registers.processors.registry.processors.find(row => row.processorId === binding.processorId);
      if (!processor) gaps.push(`No signed processor record binds this provider at ${origin}.`);
      else {
        const contracts = processor.contracts.map(({ kind, reference, effective, expires }) => ({ kind, reference, effective, expires }));
        if (!contracts.some(contract => contract.effective <= today && (contract.expires === null || contract.expires >= today))) {
          gaps.push(`Processor ${processor.processorId} has no data-handling contract in effect on ${today}.`);
        }
        processors.push({ endpointOrigin: origin, processorId: processor.processorId, legalName: processor.legalName, contracts,
          reviewDate: "not held in the signed register" });
      }
    }
    if (registers.residency.state !== "verified") {
      gaps.push(`No verified signed residency register (${DESTINATIONS_REL}) declares a region for ${origin}.`);
      continue;
    }
    const url = new URL(baseUrl);
    const destinations = registers.residency.registry.destinations.filter(row => row.channels.includes("provider") &&
      row.match.hosts.some(pattern => hostMatches(url.hostname.toLowerCase(), pattern)) &&
      (!row.match.pathPrefixes || row.match.pathPrefixes.some(prefix => prefix === "/" || url.pathname === prefix ||
        url.pathname.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`))));
    const destination = destinations.length === 1 ? destinations[0]! : null;
    if (destination?.region == null) gaps.push(`No single signed residency declaration with a region matches ${origin}.`);
    if (destination) {
      residency.push({ endpointOrigin: origin, destinationId: destination.destinationId,
        jurisdiction: destination.region?.jurisdiction ?? null, region: destination.region?.code ?? null,
        transferBasis: destination.transferBasis === null ? null : { ...destination.transferBasis } });
    }
  }
  return { processors, residency, gaps: [...new Set(gaps)] };
}

/** Builds the provider section from verified evidence. `now` decides which contracts are in effect. */
export function buildProviderSection(workspace: string, authority: ValidationEvidenceAuthority, evidence: ValidationCollection, now: number): ProviderSection {
  const served = evidence.served ?? [];
  const registers: Registers = {
    processors: pinnedSnapshot(workspace, PROCESSORS_REL, loadProcessorRegistrySnapshot(workspace), authority),
    residency: pinnedSnapshot(workspace, DESTINATIONS_REL, loadDestinationRegistrySnapshot(workspace), authority)
  };
  const declaredRoutes = evidence.verified.map(row => row.reference).filter(ref => ref.kind === "model-inventory" &&
    typeof ref.facts.provider === "string" && typeof ref.facts.model === "string");
  const providerIds = [...new Set([...served.map(request => request.providerId), ...declaredRoutes.map(ref => ref.facts.provider as string)])].sort();
  const today = new Date(now).toISOString().slice(0, 10);
  const records = providerIds.map(providerId => {
    const own = served.filter(request => request.providerId === providerId);
    const { processors, residency, gaps } = declaredFor(providerId, own, registers, today);
    return { providerId, observed: { source: OBSERVED, routes: groupRoutes(own) },
      declared: { source: DECLARED, processors, residency,
        routes: declaredRoutes.filter(ref => ref.facts.provider === providerId)
          .map(ref => ({ model: ref.facts.model as string, configPath: ref.id, configSha256: ref.digestSha256 })) },
      gaps };
  });
  return providerSectionSchema.parse({ records, unattributedResponses: evidence.servedUnattributed ?? 0,
    unverifiedSessions: evidence.unverifiable.filter(item => item.kind === "session-chain").length,
    registers: { processors: register(PROCESSORS_REL, registers.processors), residency: register(DESTINATIONS_REL, registers.residency) } });
}

/**
 * What the section contributes to the controls that ask for provider records; derived again at verification.
 * Support only when at least one provider served and every serving provider has a record without gaps.
 */
export function providerObservations(section: ProviderSection | undefined): Pick<ValidationCollection, "verified" | "unverifiable"> {
  if (section === undefined) return { verified: [], unverifiable: [] };
  const serving = section.records.filter(record => record.observed.routes.length > 0);
  const unverifiable = serving.filter(record => record.gaps.length > 0).map(record => ({
    kind: KIND, id: record.providerId, reason: record.gaps.join(" "), digestSha256: sha256Hex(canonicalize(record)) }));
  if (section.unattributedResponses > 0) {
    unverifiable.push({ kind: KIND, id: "unattributed-responses", digestSha256: sha256Hex(canonicalize(section)),
      reason: `${section.unattributedResponses} completed responses could not be tied to a signed request header.` });
  }
  if (section.unverifiedSessions > 0) {
    unverifiable.push({ kind: KIND, id: "unverified-sessions", digestSha256: sha256Hex(canonicalize(section)),
      reason: `${section.unverifiedSessions} sessions in the window did not verify, so the providers they used may be missing.` });
  }
  if (serving.length === 0 || unverifiable.length > 0) return { verified: [], unverifiable };
  const reference: ValidationReference = { kind: KIND, id: "providers", digestSha256: sha256Hex(canonicalize(section)), ts: null,
    outcome: "support", facts: { providers: serving.length,
      completedRequests: serving.reduce((sum, record) => sum + record.observed.routes.reduce((n, route) => n + route.completedRequests, 0), 0) } };
  return { verified: [{ reference }], unverifiable: [] };
}
