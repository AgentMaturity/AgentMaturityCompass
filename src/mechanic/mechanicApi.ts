import { mechanicGapForAuthority, mechanicCreatePlanForAuthority, mechanicSimulateForAuthority } from "./mechanicAnalysisPublication.js";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { appendTransparencyEntry } from "../transparency/logChain.js";
import { sha256Hex } from "../utils/hash.js";
import { loadLatestMechanicPlan, loadMechanicPlanById, verifyMechanicPlanSignatures } from "./planStore.js";
import { pathExists } from "../utils/fs.js";
import {
  assertTargetsStart,
  initMechanicTargets,
  mechanicTargetsPath,
  readMechanicTargets,
  saveMechanicTargets,
  verifyMechanicTargetsSignature
} from "./targetsStore.js";
import {
  assertProfilesStart,
  initMechanicProfiles,
  mechanicProfilesPath,
  listMechanicProfiles,
  applyMechanicProfile,
  verifyMechanicProfilesSignature
} from "./profiles.js";
import {
  assertTuningStart,
  initMechanicTuning,
  loadMechanicTuning,
  mechanicTuningPath,
  saveMechanicTuning,
  verifyMechanicTuningSignature
} from "./tuningStore.js";
import { diffMechanicPlanAgainstCurrent } from "./planDiff.js";
import { requestPlanApprovals } from "./executionEngine.js";
import { mechanicPlanExecuteForAuthority } from "./mechanicExecutionPublication.js";
import { loadLatestMechanicSimulation, verifyMechanicSimulationSignature } from "./simulator.js";
import type { MechanicScope, MechanicTargets } from "./targetSchema.js";
import type { MechanicTuning } from "./tuningSchema.js";

function normalizeScope(params: {
  scopeType?: string | null;
  scopeId?: string | null;
}): MechanicScope {
  const typeRaw = String(params.scopeType ?? "WORKSPACE").toUpperCase();
  const type = typeRaw === "AGENT" || typeRaw === "NODE" ? typeRaw : "WORKSPACE";
  const id = (params.scopeId ?? (type === "WORKSPACE" ? "workspace" : "default")).trim() || (type === "WORKSPACE" ? "workspace" : "default");
  return { type, id } as MechanicScope;
}

function appendMechanicTransparency(params: {
  workspace: string;
  type:
    | "MECHANIC_TARGETS_APPLIED"
    | "MECHANIC_PROFILE_APPLIED"
    | "MECHANIC_PLAN_CREATED"
    | "MECHANIC_PLAN_APPROVAL_REQUESTED"
    | "MECHANIC_PLAN_EXECUTED"
    | "MECHANIC_PLAN_EXECUTION_FAILED"
    | "MECHANIC_SIMULATION_CREATED";
  scopeId: string;
  sha256: string;
  artifactId: string;
}): string {
  const entry = appendTransparencyEntry({
    workspace: params.workspace,
    type: params.type,
    agentId: params.scopeId,
    artifact: {
      kind: "policy",
      sha256: params.sha256,
      id: params.artifactId
    }
  });
  return entry.hash;
}

export function initMechanicWorkspace(params: {
  workspace: string;
  scopeType?: "WORKSPACE" | "NODE" | "AGENT";
  scopeId?: string;
}) {
  const { workspace } = params;
  // Asks about every file before the first is written, so a file of the owner never leaves the others half new.
  assertTargetsStart(workspace);
  assertProfilesStart(workspace);
  assertTuningStart(workspace);
  const scope = normalizeScope({
    scopeType: params.scopeType ?? "WORKSPACE",
    scopeId: params.scopeId ?? "workspace"
  });
  const targets = initMechanicTargets({
    workspace,
    scope,
    mode: "DESIRED"
  });
  const profiles = initMechanicProfiles(workspace);
  const tuning = initMechanicTuning({
    workspace,
    scope
  });
  return {
    targets,
    profiles,
    tuning
  };
}

/** For a setup: writes only what is not there yet, and names it. A file that is there stays, whoever wrote it. */
export function initMissingMechanicFiles(workspace: string): string[] {
  const scope = normalizeScope({});
  const files: ReadonlyArray<readonly [string, () => unknown]> = [
    [mechanicTargetsPath(workspace), () => initMechanicTargets({ workspace, scope, mode: "DESIRED" })],
    [mechanicProfilesPath(workspace), () => initMechanicProfiles(workspace)],
    [mechanicTuningPath(workspace), () => initMechanicTuning({ workspace, scope })]
  ];
  const missing = files.filter(([path]) => !pathExists(path));
  for (const [, write] of missing) write();
  return missing.map(([path]) => basename(path));
}

export function mechanicTargetsForApi(workspace: string): {
  targets: MechanicTargets;
  signature: ReturnType<typeof verifyMechanicTargetsSignature>;
} {
  return {
    targets: readMechanicTargets(workspace),
    signature: verifyMechanicTargetsSignature(workspace)
  };
}

export function mechanicTargetsApplyForApi(params: {
  workspace: string;
  targets: MechanicTargets;
  reason: string;
  actor: string;
}) {
  const saved = saveMechanicTargets({
    workspace: params.workspace,
    targets: params.targets,
    reason: params.reason
  });
  const digest = sha256Hex(readFileSync(saved.path));
  const transparencyHash = appendMechanicTransparency({
    workspace: params.workspace,
    type: "MECHANIC_TARGETS_APPLIED",
    scopeId: params.targets.mechanicTargets.scope.id,
    sha256: digest,
    artifactId: `${params.targets.mechanicTargets.scope.type}:${params.targets.mechanicTargets.scope.id}`
  });
  return {
    ...saved,
    actor: params.actor,
    transparencyHash
  };
}

export function mechanicProfilesForApi(workspace: string): {
  profiles: ReturnType<typeof listMechanicProfiles>;
  signature: ReturnType<typeof verifyMechanicProfilesSignature>;
} {
  return {
    profiles: listMechanicProfiles(workspace),
    signature: verifyMechanicProfilesSignature(workspace)
  };
}

export function mechanicProfileApplyForApi(params: {
  workspace: string;
  profileId: string;
  mode: "DESIRED" | "EXCELLENCE";
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  scopeId: string;
  reason: string;
  actor: string;
}) {
  const applied = applyMechanicProfile({
    workspace: params.workspace,
    profileId: params.profileId,
    mode: params.mode,
    scopeType: params.scopeType,
    scopeId: params.scopeId,
    reason: params.reason
  });
  const digest = sha256Hex(readFileSync(applied.path));
  const transparencyHash = appendMechanicTransparency({
    workspace: params.workspace,
    type: "MECHANIC_PROFILE_APPLIED",
    scopeId: params.scopeId,
    sha256: digest,
    artifactId: params.profileId
  });
  return {
    ...applied,
    actor: params.actor,
    transparencyHash
  };
}

export function mechanicTuningForApi(workspace: string): {
  tuning: MechanicTuning;
  signature: ReturnType<typeof verifyMechanicTuningSignature>;
} {
  return {
    tuning: loadMechanicTuning(workspace),
    signature: verifyMechanicTuningSignature(workspace)
  };
}

export function mechanicTuningApplyForApi(params: {
  workspace: string;
  tuning: MechanicTuning;
  reason: string;
  actor: string;
}) {
  const saved = saveMechanicTuning({
    workspace: params.workspace,
    tuning: params.tuning,
    reason: params.reason
  });
  const digest = sha256Hex(readFileSync(saved.path));
  const transparencyHash = appendMechanicTransparency({
    workspace: params.workspace,
    type: "MECHANIC_TARGETS_APPLIED",
    scopeId: params.tuning.mechanicTuning.scope.id,
    sha256: digest,
    artifactId: "tuning"
  });
  return {
    ...saved,
    actor: params.actor,
    transparencyHash
  };
}

export async function mechanicGapForApi(params: {
  workspace: string;
  scopeType?: "WORKSPACE" | "NODE" | "AGENT";
  scopeId?: string;
}) {
  return mechanicGapForAuthority(params, () => {});
}

export async function mechanicCreatePlanForApi(params: {
  workspace: string;
  scopeType?: "WORKSPACE" | "NODE" | "AGENT";
  scopeId?: string;
}) {
  return mechanicCreatePlanForAuthority(params, () => {});
}

export function mechanicLatestPlanForApi(workspace: string): {
  plan: ReturnType<typeof loadLatestMechanicPlan>;
  signatures: ReturnType<typeof verifyMechanicPlanSignatures>;
} {
  return {
    plan: loadLatestMechanicPlan(workspace),
    signatures: verifyMechanicPlanSignatures(workspace)
  };
}

export function mechanicPlanDiffForApi(params: {
  workspace: string;
  planId: string;
}) {
  const plan = loadMechanicPlanById(params.workspace, params.planId);
  return diffMechanicPlanAgainstCurrent({
    workspace: params.workspace,
    plan
  });
}

export function mechanicPlanRequestApprovalForApi(params: {
  workspace: string;
  planId: string;
  actor: string;
  reason: string;
}) {
  const requested = requestPlanApprovals({
    workspace: params.workspace,
    planId: params.planId,
    actor: params.actor,
    reason: params.reason
  });
  const digest = sha256Hex(Buffer.from(JSON.stringify(requested.approvalRequests), "utf8"));
  const transparencyHash = appendMechanicTransparency({
    workspace: params.workspace,
    type: "MECHANIC_PLAN_APPROVAL_REQUESTED",
    scopeId: requested.plan.scope.id,
    sha256: digest,
    artifactId: requested.plan.planId
  });
  return {
    ...requested,
    transparencyHash
  };
}

export async function mechanicPlanExecuteForApi(params: {
  workspace: string;
  planId: string;
}) {
  return mechanicPlanExecuteForAuthority(params, () => {});
}

export async function mechanicSimulateForApi(params: {
  workspace: string;
  planId: string;
}) {
  return mechanicSimulateForAuthority(params, () => {});
}

export function mechanicLatestSimulationForApi(workspace: string): {
  simulation: ReturnType<typeof loadLatestMechanicSimulation>;
  signature: ReturnType<typeof verifyMechanicSimulationSignature>;
} {
  return {
    simulation: loadLatestMechanicSimulation(workspace),
    signature: verifyMechanicSimulationSignature(workspace)
  };
}

export function verifyMechanicWorkspace(workspace: string): {
  ok: boolean;
  errors: string[];
  targets: ReturnType<typeof verifyMechanicTargetsSignature>;
  profiles: ReturnType<typeof verifyMechanicProfilesSignature>;
  tuning: ReturnType<typeof verifyMechanicTuningSignature>;
  plans: ReturnType<typeof verifyMechanicPlanSignatures>;
  simulation: ReturnType<typeof verifyMechanicSimulationSignature>;
} {
  const targets = verifyMechanicTargetsSignature(workspace);
  const profiles = verifyMechanicProfilesSignature(workspace);
  const tuning = verifyMechanicTuningSignature(workspace);
  const plans = verifyMechanicPlanSignatures(workspace);
  const simulation = verifyMechanicSimulationSignature(workspace);
  const errors: string[] = [];
  if (!targets.valid) {
    errors.push(`targets: ${targets.reason ?? "invalid signature"}`);
  }
  if (!profiles.valid) {
    errors.push(`profiles: ${profiles.reason ?? "invalid signature"}`);
  }
  if (!tuning.valid) {
    errors.push(`tuning: ${tuning.reason ?? "invalid signature"}`);
  }
  if (plans.latest.signatureExists && !plans.latest.valid) {
    errors.push(`latest plan: ${plans.latest.reason ?? "invalid signature"}`);
  }
  for (const row of plans.snapshots) {
    if (!row.verify.valid) {
      errors.push(`plan snapshot ${row.path}: ${row.verify.reason ?? "invalid signature"}`);
    }
  }
  if (simulation.signatureExists && !simulation.valid) {
    errors.push(`simulation: ${simulation.reason ?? "invalid signature"}`);
  }
  return {
    ok: errors.length === 0,
    errors,
    targets,
    profiles,
    tuning,
    plans,
    simulation
  };
}
