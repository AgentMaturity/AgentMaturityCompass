import jcs from "canonicalize";
import { getPublicKeyPem } from "../crypto/keys.js";
import { boundProviderKey } from "../keys/keyset.js";
import { metaOf } from "../session/sessionRewind.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import type { RunManifest } from "./runManifestVerification.js";

export type Meta = Record<string, unknown>;
type Identity = RunManifest["identity"];
type Trigger = NonNullable<Identity["trigger"]>;
export interface StudioManifestContext {
  readonly trigger: Trigger;
  readonly trial: RunManifest["trial"];
  readonly practice?: boolean;
  readonly agentId: string;
  readonly expectedModel?: string;
  readonly expectedProvider?: string;
}
export const digest = (value: unknown) => sha256Hex(jcs(value)!);
export const object = (value: unknown): Meta =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Meta : {};
export function label(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._+:/-]{0,199}$/.test(value)
    && !value.includes("://") && !secretRegions(value).length ? value : "undisclosed";
}
export function hash(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : null;
}
export const route = (row: { providerId?: unknown; model?: unknown }) =>
  ({ providerId: label(row.providerId), model: label(row.model) });

/** Stable per monitor. Do not send a raw user, service, lease or process ID with the file. */
export function runTrigger(monitor: string, kind: Trigger["kind"], provider: string, subject: string): Trigger {
  return { kind, provider: label(provider), subjectSha256: digest(["amc/trigger/v1", monitor, kind, provider, subject]) };
}

export function openingIdentity(agentId: string, opening: Meta, monitor: string, studio?: StudioManifestContext): Identity {
  const lease = object(opening.runIdentity), credential = object(lease.credential);
  const recorded = object(lease.triggering);
  const runAs = object(lease.acting).runAs;
  if (lease.schema === "amc.run-identity/v1" && object(lease.acting).agentId === agentId &&
      credential.type === "lease" && (credential.version === 1 || credential.version === 2)) {
    let trigger: Identity["trigger"] = null;
    if (recorded.kind === "service" && typeof recorded.serviceId === "string") {
      trigger = runTrigger(monitor, "service", "workload", recorded.serviceId);
    } else if ((recorded.kind === "human" || recorded.kind === "user") &&
        typeof recorded.identityProvider === "string" && typeof recorded.subject === "string") {
      trigger = runTrigger(monitor, recorded.kind, recorded.identityProvider, recorded.subject);
    }
    const delegateSha256 = typeof runAs === "string" && runAs !== agentId
      ? digest(["amc/delegate/v1", monitor, agentId, runAs]) : null;
    return { agentId: label(agentId), delegateSha256, credential: credential.version === 1 ? "lease-v1" : "lease-v2",
      trigger: trigger ?? studio?.trigger ?? null, delegationChainDigest: hash(credential.delegationChainDigest) };
  }
  return { agentId: label(agentId), delegateSha256: null, trigger: studio?.trigger ?? null,
    credential: studio ? "studio-session" : "not-recorded", delegationChainDigest: null };
}

/** Read-only display. Only an anchored issuance can turn these observations into a signed claim. */
export function sessionRunFacts(workspace: string, rows: readonly EvidenceEvent[]) {
  const opened = rows[0];
  const opening = opened?.event_type === "session/open" ? metaOf(opened) : {};
  const id = typeof opening.agentId === "string" ? opening.agentId : null;
  let principal: Identity | null = null;
  if (id && opening.runIdentity) {
    try {
      const monitor = boundProviderKey(workspace, "ledger-row")?.publicKeyPem ?? getPublicKeyPem(workspace, "monitor");
      principal = openingIdentity(id, opening, sha256Hex(monitor));
    } catch { /* Without a public key, no comparable principal fingerprint is available. */ }
  }
  const models = new Map<string, ReturnType<typeof route>>();
  for (const row of rows) {
    if (row.event_type !== "request/header") continue;
    const meta = metaOf(row);
    const model = route({ providerId: meta.providerId, model: meta.model });
    models.set(JSON.stringify(model), model);
  }
  return { verification: "not-checked" as const, agentId: id && label(id),
    trigger: principal?.trigger ?? null, delegateSha256: principal?.delegateSha256 ?? null, models: [...models.values()] };
}
