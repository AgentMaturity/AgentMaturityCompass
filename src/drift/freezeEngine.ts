import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { getPublicKeyPem, verifyHexDigestAny } from "../crypto/keys.js";
import { assertKeysetComplete, boundProviderKey, keysetDeclared } from "../keys/keyset.js";
import { getPurposeKeyHistory, readHistory } from "../keys/signingKeys.js";
import { assertOwnerMode, getMode } from "../mode/mode.js";
import { agentMarker } from "../vault/operatorContext.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { prepareFreezeSignature, prepareFreezeSignatureAsync, type PreparedFreezeSignature } from "./freezePreparation.js";
import { getAgentPaths, resolveAgentId } from "../fleet/paths.js";
import type { ActionClass } from "../types.js";
import { pathExists, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { childPath } from "../utils/pathSafety.js";
import { killSwitchFrozenClasses } from "../runtime/killSwitch.js";

const incidentSchema = z.object({
  v: z.literal(1),
  incidentId: z.string().min(1),
  agentId: z.string().min(1),
  createdTs: z.number().int(),
  frozenBy: z.string().min(1).optional(),
  ruleId: z.string().min(1),
  previousRunId: z.string().min(1),
  currentRunId: z.string().min(1),
  deltas: z.object({
    overallDrop: z.number(),
    integrityDrop: z.number(),
    correlationDrop: z.number(),
    maxLayerDrop: z.number()
  }),
  comparisonWindow: z.object({
    requestedSize: z.number().int().min(1),
    runIds: z.array(z.string().min(1)).min(1),
    startTs: z.number(),
    endTs: z.number(),
    confirmation: z.enum(["confirmed", "unconfirmed"]),
    method: z.enum(["single-run", "median-bootstrap-95"])
  }).optional(),
  remediation: z.object({
    concept: z.array(z.string()),
    culture: z.array(z.string()),
    capabilities: z.array(z.string()),
    configuration: z.array(z.string())
  }),
  freeze: z.object({
    active: z.boolean(),
    actionClasses: z.array(
      z.enum([
        "READ_ONLY",
        "WRITE_LOW",
        "WRITE_HIGH",
        "DEPLOY",
        "SECURITY",
        "FINANCIAL",
        "NETWORK_EXTERNAL",
        "DATA_EXPORT",
        "IDENTITY"
      ])
    ),
    reason: z.string()
  }),
  signature: z.string().min(1)
});

export type FreezeIncident = z.infer<typeof incidentSchema>;

interface SignedDigest {
  digestSha256: string;
  signature: string;
  signedTs: number;
  signer: "auditor";
}

function incidentsDir(workspace: string, agentId: string): string {
  return join(getAgentPaths(workspace, agentId).rootDir, "incidents");
}

function incidentPath(workspace: string, agentId: string, incidentId: string): string {
  return childPath(incidentsDir(workspace, agentId), "the incidents folder", `${incidentId}.json`);
}

function incidentLiftPath(workspace: string, agentId: string, incidentId: string): string {
  return childPath(incidentsDir(workspace, agentId), "the incidents folder", `${incidentId}.lift.json`);
}

/** Historical local admission, never a carried signer or broad auditor-purpose union. */
function freezeKeys(workspace: string): string[] {
  assertKeysetComplete(workspace);
  const keys = getPurposeKeyHistory(workspace, "artifact-seal");
  if (keysetDeclared(workspace) && boundProviderKey(workspace, "artifact-seal") === null) {
    const history = readHistory(workspace, "auditor", getPublicKeyPem(workspace, "auditor"));
    keys.push(...(history?.entries.filter(entry => entry.source === "imported").map(entry => entry.publicKeyPem) ?? []));
  }
  return keys;
}

function recordBytes(path: string): Buffer | null {
  try { return readFileSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
function matches(path: string, expected: Buffer | null): boolean {
  const current = recordBytes(path); return expected === null ? current === null : current !== null && expected.equals(current);
}
function publishRecord(workspace: string, agentId: string, target: string, expected: Buffer | null,
  body: unknown, signed: PreparedFreezeSignature, beforePublish: () => void, source?: { path: string; bytes: Buffer }): void {
  const bytes = JSON.stringify(body, null, 2), root = dirname(target);
  withControlFileLock({ root, name: "freeze-publication", operation: () => {
    beforePublish();
    if (incidentsDir(workspace, agentId) !== root) throw new Error("selected freeze publication directory changed while signing was prepared");
    signed.assertCurrent();
    if ((source !== undefined && !matches(source.path, source.bytes)) || !matches(target, expected))
      throw new Error("freeze source or destination changed while signing was prepared");
    writeFileAtomic(target, bytes, 0o644);
  } });
}

/** Preparation-only old source/target negative. No signer, await or positive authority enters this short lock. */
function freezePreparationGuard(prepared: { workspace: string; agentId: string; target: string; expected: Buffer | null;
  source?: { path: string; bytes: Buffer } }, beforePublish: () => void): () => void {
  return () => withControlFileLock({ root: dirname(prepared.target), name: "freeze-publication", operation: () => {
    beforePublish();
    if (incidentsDir(prepared.workspace, prepared.agentId) !== dirname(prepared.target))
      throw new Error("selected freeze publication directory changed while signing was prepared");
    if ((prepared.source !== undefined && !matches(prepared.source.path, prepared.source.bytes)) || !matches(prepared.target, prepared.expected))
      throw new Error("freeze source or destination changed while signing was prepared");
  } });
}
export function verifyIncidentSignature(workspace: string, incident: FreezeIncident): boolean {
  const payload: Omit<FreezeIncident, "signature"> = {
    v: incident.v,
    incidentId: incident.incidentId,
    agentId: incident.agentId,
    createdTs: incident.createdTs,
    ...(incident.frozenBy === undefined ? {} : { frozenBy: incident.frozenBy }),
    ruleId: incident.ruleId,
    previousRunId: incident.previousRunId,
    currentRunId: incident.currentRunId,
    deltas: incident.deltas,
    ...(incident.comparisonWindow === undefined ? {} : { comparisonWindow: incident.comparisonWindow }),
    remediation: incident.remediation,
    freeze: incident.freeze
  };
  const digest = sha256Hex(canonicalize(payload));
  try { return verifyHexDigestAny(digest, incident.signature, freezeKeys(workspace)); } catch { return false; }
}

interface CreateFreezeIncidentParams {
  workspace: string;
  agentId?: string;
  frozenBy?: string;
  ruleId: string;
  previousRunId: string;
  currentRunId: string;
  deltas: {
    overallDrop: number;
    integrityDrop: number;
    correlationDrop: number;
    maxLayerDrop: number;
  };
  actionClasses: ActionClass[];
  recordOnly?: true;
  reason: string;
  remediation?: FreezeIncident["remediation"];
  comparisonWindow?: FreezeIncident["comparisonWindow"];
}

function prepareIncident(input: CreateFreezeIncidentParams) {
  const params = { ...input, deltas: { ...input.deltas }, actionClasses: [...input.actionClasses],
    ...(input.comparisonWindow === undefined ? {} : { comparisonWindow: { ...input.comparisonWindow, runIds: [...input.comparisonWindow.runIds] } }),
    ...(input.remediation === undefined ? {} : { remediation: { concept: [...input.remediation.concept], culture: [...input.remediation.culture],
      capabilities: [...input.remediation.capabilities], configuration: [...input.remediation.configuration] } }) };
  const agentId = resolveAgentId(params.workspace, params.agentId);
  const payload: Omit<FreezeIncident, "signature"> = {
    v: 1,
    incidentId: `incident_${randomUUID().replace(/-/g, "")}`,
    agentId,
    createdTs: Date.now(),
    ...(params.frozenBy === undefined ? {} : { frozenBy: params.frozenBy }),
    ruleId: params.ruleId,
    previousRunId: params.previousRunId,
    currentRunId: params.currentRunId,
    deltas: params.deltas,
    ...(params.comparisonWindow === undefined ? {} : { comparisonWindow: params.comparisonWindow }),
    remediation: params.remediation ?? {
      concept: ["Clarify mission constraints and target posture for affected questions."],
      culture: ["Reinforce truth protocol and governance refusal behavior."],
      capabilities: ["Add regression eval coverage for failed assurance checks."],
      configuration: ["Tighten gateway/toolhub policies and re-run sandboxed evidence capture."]
    },
    freeze: {
      // Only a signed rule explicitly opting in can create an incident without a pause.
      // Empty classes alone retain the historical behavior of existing callers.
      active: params.recordOnly !== true || params.actionClasses.length > 0,
      actionClasses: params.actionClasses,
      reason: params.reason
    }
  };
  const target = incidentPath(params.workspace, agentId, payload.incidentId), expected = recordBytes(target);
  if (expected !== null) throw new Error("freeze incident destination already exists");
  return { workspace: params.workspace, agentId, payload, target, expected, digest: sha256Hex(canonicalize(payload)) };
}

export function createFreezeIncident(params: CreateFreezeIncidentParams): FreezeIncident {
  return createFreezeIncidentForSnapshot(params, () => {});
}
/** Internal retained synchronous decision path; the guard only adds a used-input refusal. */
export function createFreezeIncidentForSnapshot(params: CreateFreezeIncidentParams, beforePublish: () => void): FreezeIncident {
  const prepared = prepareIncident(params); beforePublish();
  const signed = prepareFreezeSignature(prepared.workspace, prepared.digest), incident = { ...prepared.payload, signature: signed.signature };
  publishRecord(prepared.workspace, prepared.agentId, prepared.target, prepared.expected, incident, signed, beforePublish);
  return incident;
}

export async function createFreezeIncidentAsync(params: CreateFreezeIncidentParams): Promise<FreezeIncident> {
  return createFreezeIncidentForAuthority(params, () => {});
}

/** Internal maintained handoff. The callback only adds refusal; it supplies no signer or positive authority. */
export async function createFreezeIncidentForAuthority(params: CreateFreezeIncidentParams, beforePublish: () => void): Promise<FreezeIncident> {
  const prepared = prepareIncident(params); beforePublish();
  const signed = await prepareFreezeSignatureAsync(prepared.workspace, prepared.digest, freezePreparationGuard(prepared, beforePublish));
  const incident = { ...prepared.payload, signature: signed.signature };
  publishRecord(prepared.workspace, prepared.agentId, prepared.target, prepared.expected, incident, signed, beforePublish);
  return incident;
}

function readIncidents(workspace: string, agentId: string) {
  const dir = incidentsDir(workspace, agentId);
  const incidents: FreezeIncident[] = [], problems: string[] = [];
  let names: string[];
  try { names = readdirSync(dir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    names = [];
  }
  for (const name of names) {
    if (!name.endsWith(".json") || name.endsWith(".lift.json")) continue;
    try {
      const incident = incidentSchema.parse(JSON.parse(readFileSync(join(dir, name), "utf8")));
      if (incident.agentId !== agentId || name !== incident.incidentId + ".json") throw new Error("Wrong stop");
      incidents.push(incident);
    } catch { problems.push(`unreadable incident file ${name}`); }
  }
  return { incidents: incidents.sort((a, b) => b.createdTs - a.createdTs), problems };
}

export function listIncidents(workspace: string, agentId?: string): FreezeIncident[] {
  return readIncidents(workspace, resolveAgentId(workspace, agentId)).incidents;
}

/** A freeze is lifted only by a lift record signed by the auditor key for this incident and agent; a bare file lifts nothing. */
function isLifted(workspace: string, agentId: string, incidentId: string): boolean {
  const path = incidentLiftPath(workspace, agentId, incidentId);
  if (!pathExists(path)) return false;
  try {
    const lift = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if (lift.v !== 1 || lift.incidentId !== incidentId || lift.agentId !== agentId
      || typeof lift.liftedTs !== "number" || typeof lift.reason !== "string" || typeof lift.signature !== "string") return false;
    if (lift.liftedBy !== undefined && typeof lift.liftedBy !== "string") return false;
    const digest = sha256Hex(canonicalize({ v: 1, incidentId, agentId, liftedTs: lift.liftedTs, reason: lift.reason,
      ...(lift.liftedBy === undefined ? {} : { liftedBy: lift.liftedBy }) }));
    return verifyHexDigestAny(digest, lift.signature, freezeKeys(workspace));
  } catch {
    return false;
  }
}

/**
 * Every class above READ_ONLY. An incident file that cannot be read or whose signature fails holds these until an operator
 * restores or removes it: tampering with a freeze must never lift it (fail closed).
 */
const INTEGRITY_FREEZE_CLASSES: readonly ActionClass[] = [
  "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"
];

function activeIncidents(workspace: string, resolved: string) {
  const { incidents, problems } = readIncidents(workspace, resolved);
  const active = incidents.filter(incident => {
    if (!verifyIncidentSignature(workspace, incident)) {
      problems.push(`incident ${incident.incidentId} signature invalid`);
      return false;
    }
    return incident.freeze.active && !isLifted(workspace, resolved, incident.incidentId);
  });
  return { active, integrityProblems: problems };
}

export const MANUAL_FREEZE_RULE_ID = "manual-freeze";

/** Only group a person's stops. A rule still needs its own explicit lift. */
export function freezeLiftTargets(workspace: string, agentId: string, incidentId: string): string[] {
  const { active } = activeIncidents(workspace, resolveAgentId(workspace, agentId));
  const manual = active.filter(row => row.ruleId === MANUAL_FREEZE_RULE_ID).map(row => row.incidentId);
  return manual.includes(incidentId) ? [incidentId, ...manual.filter(id => id !== incidentId)] : [incidentId];
}

export function activeFreezeStatus(workspace: string, agentId?: string): {
  active: boolean;
  incidentIds: string[];
  incidents: { incidentId: string; createdTs: number; reason: string; frozenBy?: string }[];
  actionClasses: ActionClass[];
  /** Incident files that could not be read or verified; each holds every class above READ_ONLY. */
  integrityProblems: string[];
} {
  const resolved = resolveAgentId(workspace, agentId);
  const { active, integrityProblems } = activeIncidents(workspace, resolved);
  // P2-26: an active kill switch freezes its classes here too, so toolhub's incident-freeze path refuses them.
  const killed = killSwitchFrozenClasses(workspace, resolved, ["READ_ONLY", ...INTEGRITY_FREEZE_CLASSES]);
  const actionClasses = [...new Set([
    ...active.flatMap((incident) => incident.freeze.actionClasses),
    ...(integrityProblems.length > 0 ? INTEGRITY_FREEZE_CLASSES : []),
    ...killed.classes
  ])] as ActionClass[];
  return {
    active: active.length > 0 || integrityProblems.length > 0 || killed.classes.length > 0,
    incidents: active.map(({ incidentId, createdTs, freeze, frozenBy }) => ({
      incidentId, createdTs, reason: freeze.reason, ...(frozenBy === undefined ? {} : { frozenBy })
    })),
    incidentIds: [...active.map((incident) => incident.incidentId), ...(integrityProblems.length > 0 ? ["integrity"] : []), ...killed.ids],
    actionClasses,
    integrityProblems
  };
}

/** Where a person lifts, the first lift stays as it was signed: a second one would replace that person's name and words. */
export class FreezeNotActive extends Error {
  readonly code = "FREEZE_NOT_ACTIVE" as const;
  constructor() { super("This stop has already ended. Check the agent again."); }
}
interface LiftFreezeParams { workspace: string; agentId?: string; incidentId: string; reason: string; liftedBy?: string;
  /** Refuse a stop that has already ended. The library calls leave this out and keep their repeatable lift. */ once?: boolean }

function prepareLift(input: LiftFreezeParams) {
  const params = { ...input }, agentId = resolveAgentId(params.workspace, params.agentId);
  if (!/^[a-zA-Z0-9_-]+$/.test(params.incidentId)) throw new Error("Incident not found: invalid id");
  const sourcePath = incidentPath(params.workspace, agentId, params.incidentId), sourceBytes = recordBytes(sourcePath);
  if (sourceBytes === null) throw new Error(`Incident not found: ${params.incidentId}`);
  const incident = incidentSchema.parse(JSON.parse(sourceBytes.toString("utf8")));
  if (incident.incidentId !== params.incidentId || incident.agentId !== agentId || !verifyIncidentSignature(params.workspace, incident))
    throw new Error(`Incident signature invalid: ${params.incidentId}`);
  if (params.once && isLifted(params.workspace, agentId, incident.incidentId)) throw new FreezeNotActive();
  const payload = { v: 1, incidentId: incident.incidentId, agentId, liftedTs: Date.now(),
    reason: params.liftedBy ? `Lifted by ${params.liftedBy}: ${params.reason}` : params.reason,
    ...(params.liftedBy ? { liftedBy: params.liftedBy } : {}) };
  const target = incidentLiftPath(params.workspace, agentId, params.incidentId);
  return { workspace: params.workspace, agentId, payload, target, expected: recordBytes(target),
    source: { path: sourcePath, bytes: sourceBytes }, digest: sha256Hex(canonicalize(payload)) };
}

/** Lifting a freeze needs a person. Every lift path (CLI, SDK, Studio routes, router fallbacks) reaches liftFreeze or
 * liftFreezeForAuthority, which call this first: a process carrying an agent marker, or a workspace in agent mode, is refused
 * (the same gate as the untrusted-input guard switch), so an agent cannot unfreeze itself or another agent. */
class FreezeLiftRefused extends Error {
  readonly code = "PERSON_REQUIRED" as const;
}
export function assertPersonLifts(workspace: string): void {
  const marker = agentMarker();
  if (marker === null && getMode(workspace) !== "agent") return;
  throw new FreezeLiftRefused(`Lifting a freeze needs a person, and ${marker === null ? "this workspace is in agent mode"
    : `this process carries the agent marker ${marker}`}. Run amc freeze lift yourself in your own terminal.`);
}

export function liftFreeze(params: LiftFreezeParams): { liftPath: string } {
  assertPersonLifts(params.workspace);
  const prepared = prepareLift(params), signed = prepareFreezeSignature(prepared.workspace, prepared.digest);
  publishRecord(prepared.workspace, prepared.agentId, prepared.target, prepared.expected, { ...prepared.payload, signature: signed.signature }, signed, () => {}, prepared.source);
  return { liftPath: prepared.target };
}

export async function liftFreezeAsync(params: LiftFreezeParams): Promise<{ liftPath: string }> {
  return liftFreezeForAuthority(params, () => {});
}

/** Internal trusted caller handoff; mode and original purpose remain mandatory after the caller guard. */
export async function liftFreezeForAuthority(input: LiftFreezeParams, beforePublish: () => void): Promise<{ liftPath: string }> {
  const params = { ...input }; assertPersonLifts(params.workspace); assertOwnerMode(params.workspace, "freeze lift");
  const prepared = prepareLift(params); beforePublish(); assertOwnerMode(prepared.workspace, "freeze lift");
  const signed = await prepareFreezeSignatureAsync(prepared.workspace, prepared.digest,
    freezePreparationGuard(prepared, () => { beforePublish(); assertOwnerMode(prepared.workspace, "freeze lift"); }));
  publishRecord(prepared.workspace, prepared.agentId, prepared.target, prepared.expected, { ...prepared.payload, signature: signed.signature }, signed,
    () => { beforePublish(); assertOwnerMode(prepared.workspace, "freeze lift"); }, prepared.source);
  return { liftPath: prepared.target };
}
