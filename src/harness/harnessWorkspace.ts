/**
 * HP-35: the workspace half of the harness record, read from the workspace and this machine with the inputs the session
 * really uses (its skill roots and offered skills, its credentials home), passed in from composition (review H2).
 * Read-only: nothing here records consent, trust or a review (folder trust is read with `folderContentVerdict`, never
 * `admitFolderContent`; skill and sub-agent roots are derived from that verdict, review M7). Every file this module
 * reads itself goes through the contained reader (src/harness/harnessRead.ts). A part that cannot be read, or whose
 * value does not fit its schema, becomes `{ unreadable: <code> }` in that part only (review M5), and never stops a session.
 */
import { basename, dirname, join } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { agentDefinitionsDigest, readAgentDefinitions } from "../agent/agentDefinitions.js";
import { defaultApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { activeControlPlan } from "../catalog/compiler/activate.js";
import { buildEnforceResourceManifest, candidateResources } from "../enforce/resourceManifest.js";
import { loadNativeCommandHooks } from "../extensions/nativeCommandHookConfig.js";
import { managedExtensionRefusal, managedMcpServerRefusal } from "../managed/managedFloor.js";
import { loadManagedState, type ManagedState } from "../managed/managedPolicy.js";
import { listScopedMcpConfigs, scopedMcpDirs } from "../mcp/mcpScopes.js";
import { nativeMcpPinState } from "../mcp/nativeMcpReviewPin.js";
import { nativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { folderContentVerdict } from "../security/workspaceTrust.js";
import { governedSkillCatalog, type GovernedSkill } from "../skills/skillTiers.js";
import { homeSkillRoot, workspaceSkillRoots } from "../skills/skillTurn.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { amcVersion } from "../version.js";
import { checkWorkspacePart, type WorkspaceHarness } from "./harnessRecord.js";
import { cachedByWalk, HarnessReadError, statWalk, structuredFileDigest } from "./harnessRead.js";
import { instructionFilesPart } from "./harnessInstructions.js";

/** What the session used, when known: the toolset's skill roots and offered skills, and the credentials home. */
export interface HarnessSources {
  readonly skillRoots?: readonly string[];
  /** The skills the session's toolset offers (its catalog, narrowed by a sub-agent's `skills:`), reused as is (M2). */
  readonly skills?: readonly GovernedSkill[];
  readonly amcHome?: string;
}

/** Unhashed context recorded beside the record: what a person needs to find things, which differs between machines. */
export interface WorkspaceHarnessContext {
  readonly folderTrustReason: string | null;
  readonly managedFloor: { readonly sequence: number; readonly sha256: string; readonly signerKeyIds: readonly string[] } | null;
  readonly skillPaths: readonly { readonly name: string; readonly sourcePath: string }[];
  /** Parts that could not be read, with their code (never the message, which may hold a path). */
  readonly unreadable: readonly { readonly component: string; readonly code: string }[];
  /** The roots and home this record was read with, so `amc harness verify` reads the same ones (review M6). */
  readonly inputs: { readonly skillRoots: readonly string[]; readonly amcHome: string | null };
}

/** The floor's rules without its sequence and dates, so a re-signed copy of the same rules (an MDM refresh) is the same harness. */
export function floorComponent(state: ManagedState): WorkspaceHarness["managedFloor"] {
  if (state.state !== "active") return { state: state.state, policyId: null, rulesSha256: null };
  const { sequence: _sequence, issuedAt: _issuedAt, expiresAt: _expiresAt, ...rules } = state.policy;
  return { state: "active", policyId: state.policy.policyId, rulesSha256: sha256Hex(canonicalize(rules)) };
}

/** Also what the page Hooks says about them (src/extensions/hookDesk.ts). */
export function hooksComponent(workspace: string, trusted: boolean, floor: ManagedState): Exclude<WorkspaceHarness["hooks"], { unreadable: string }> {
  if (!trusted) return { active: false, status: "folder-not-trusted", trustMark: null };
  if (managedExtensionRefusal(floor, "workspaceCommandHooks") !== null) return { active: false, status: "turned-off-by-floor", trustMark: null };
  const load = loadNativeCommandHooks(workspace);
  // Only hooks that run shape the agent; an untrusted or invalid file is named by its status, not its bytes.
  return load.status === "trusted" ? { active: true, status: "trusted", trustMark: load.mark } : { active: false, status: load.status, trustMark: null };
}

/** The roots a session reads by default: the home, and the folder's own only when trusted; never asks for consent (M7). */
function defaultSkillRoots(workspace: string, trusted: boolean, amcHome?: string): readonly string[] {
  const all = workspaceSkillRoots(workspace, amcHome, { ignoreFolderTrust: true });
  return trusted ? all : all.slice(0, amcHome === "" ? 0 : 1);
}

/** Sub-agent definition roots, as `agentDefinitionRoots` maps them: beside each skills root, and a home's only when the caller named it. */
function definitionRoots(skillRoots: readonly string[], amcHome: string | undefined): string[] {
  const named = amcHome === undefined && skillRoots[0] === homeSkillRoot(resolveAmcHome()) ? skillRoots.slice(1) : skillRoots;
  return named.filter(root => basename(root) === "skills" && basename(dirname(root)) !== ".agents").map(root => join(dirname(root), "agents"));
}

function mcpComponent(workspace: string, trusted: boolean, floor: ManagedState, amcHome?: string) {
  // L7: a floor with workspaceMcpServers false starts no server at all. HP-19: no project server from an untrusted folder.
  if (managedExtensionRefusal(floor, "workspaceMcpServers") !== null) return { servers: [], reviewedBeforePinning: [] };
  const dirs = scopedMcpDirs(workspace, amcHome);
  const entries = listScopedMcpConfigs(workspace, dirs).entries.filter(entry => (trusted || entry.scope === "user") && managedMcpServerRefusal(floor, entry.config.server) === null).map(entry => {
    const digest = structuredFileDigest(dirs[entry.scope], `${entry.id}.json`);
    const admitted = entry.signatureValid !== false && entry.reviewBindingValid !== false && entry.rollbackStatus !== "refused";
    const pinState = admitted ? nativeMcpPinState(entry.config) : "unreviewed";
    if (pinState !== "unreviewed" && digest !== sha256Hex(canonicalize(entry.config))) throw new HarnessReadError("mcp-config-changed");
    return { scope: entry.scope, id: entry.id, sha256: digest ?? entry.sha256, pinState };
  });
  return {
    servers: entries.map(({ pinState, ...entry }) => pinState === "unreviewed" || pinState === "reviewed-before-pinning" ? entry : { ...entry, pinState }),
    reviewedBeforePinning: entries.flatMap(({ scope, id, pinState }) => pinState === "reviewed-before-pinning" ? [`${scope}:${id}`] : []),
  };
}

function compiledPolicyComponent(workspace: string): WorkspaceHarness["compiledPolicy"] {
  const plan = activeControlPlan(workspace);
  return plan === null ? null : { policyDigest: plan.runtimePolicy.policyDigest, planDigest: plan.digest };
}

/** The Enforce resource manifest digest, recomputed only when the agent's files moved, or the counts past the caps. */
function agentResourcesComponent(workspace: string, agentId: string): WorkspaceHarness["agentResources"] {
  const walk = statWalk(workspace, candidateResources(workspace, agentId).map(candidate => candidate.path));
  if ("capped" in walk) return walk;
  return cachedByWalk(`${workspace}\0${agentId}`, walk.fingerprint, () => buildEnforceResourceManifest({ workspace, agentId }).resourcesSha256);
}

/** M6: an absent approval policy is the default policy AMC writes, so a run writing that default is the same harness. */
function approvalPolicyComponent(workspace: string, defaultDigest: () => string): string {
  return structuredFileDigest(workspace, ".amc/approval-policy.yaml") ?? defaultDigest();
}

type Reader = <K extends keyof WorkspaceHarness>(name: K, fn: () => unknown) => WorkspaceHarness[K];

function parts(workspace: string, agentId: string, read: Reader, input: { trusted: boolean; floor: ManagedState; roots: readonly string[]; amcHome: string | undefined;
  mcpServers: WorkspaceHarness["mcpServers"]; defaultApproval: () => string }): Omit<WorkspaceHarness, "folderTrust" | "skills"> {
  const { trusted, floor, mcpServers } = input;
  return {
    amcVersion,
    instructionFiles: read("instructionFiles", () => instructionFilesPart(workspace, trusted)),
    hooks: read("hooks", () => hooksComponent(workspace, trusted, floor)),
    toolsConfig: read("toolsConfig", () => {
      const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
      return { sha256: snapshot.digestSha256 ?? null, signed: snapshot.signatureValid };
    }),
    actionPolicy: read("actionPolicy", () => structuredFileDigest(workspace, ".amc/action-policy.yaml")),
    approvalPolicy: read("approvalPolicy", () => approvalPolicyComponent(workspace, input.defaultApproval)),
    budgets: read("budgets", () => structuredFileDigest(workspace, ".amc/budgets.yaml")),
    compiledPolicy: read("compiledPolicy", () => compiledPolicyComponent(workspace)),
    managedFloor: floorComponent(floor),
    mcpServers,
    subagents: read("subagents", () => agentDefinitionsDigest(readAgentDefinitions(definitionRoots(input.roots, input.amcHome)).definitions)),
    agentResources: read("agentResources", () => agentResourcesComponent(workspace, agentId)),
    sandbox: read("sandbox", () => nativeShellReadiness(workspace).decision)
  };
}

/** Reads the workspace half of the record and its unhashed context. Never throws for one part. */
export function readWorkspaceHarness(workspace: string, agentId: string, sources: HarnessSources = {},
  defaultApproval: () => string = defaultApprovalDigest): {
  workspace: WorkspaceHarness;
  context: WorkspaceHarnessContext;
  /** CLI display data kept outside the record and session evidence context. */
  mcpReviewedBeforePinning?: readonly string[];
} {
  const unreadable: { component: string; code: string }[] = [];
  const read: Reader = (name, fn) => {
    try {
      const value = checkWorkspacePart(name, fn());
      if (typeof value === "object" && value !== null && "unreadable" in value) unreadable.push({ component: name, code: String(value.unreadable) });
      return value;
    } catch (error) {
      const code = error instanceof HarnessReadError ? error.code
        : String((error as { code?: unknown }).code ?? "error").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 48) || "error";
      unreadable.push({ component: name, code });
      return { unreadable: code } as WorkspaceHarness[typeof name];
    }
  };
  let verdict: { loaded: boolean; reason: string } | null = null;
  const folderTrust = read("folderTrust", () => { verdict = folderContentVerdict(workspace); return { trusted: verdict.loaded }; });
  const trusted = !("unreadable" in folderTrust) && folderTrust.trusted;
  const floor = loadManagedState();
  const roots = sources.skillRoots ?? defaultSkillRoots(workspace, trusted, sources.amcHome);
  let offered: readonly GovernedSkill[] = [];
  const skills = read("skills", () => {
    offered = sources.skills ?? governedSkillCatalog(roots).skills;
    return offered.map(skill => ({ name: skill.name, tier: skill.governance.tier, scope: skill.governance.scope, sha256: skill.digest, treeSha256: skill.governance.treeSha256 }));
  });
  let mcpReviewedBeforePinning: string[] = [];
  const mcpServers = read("mcpServers", () => {
    const mcp = mcpComponent(workspace, trusted, floor, sources.amcHome);
    mcpReviewedBeforePinning = mcp.reviewedBeforePinning;
    return mcp.servers;
  });
  const value: WorkspaceHarness = { folderTrust, skills, ...parts(workspace, agentId, read, { trusted, floor, roots, amcHome: sources.amcHome, mcpServers, defaultApproval }) };
  const managedFloor = floor.state === "active" ? { sequence: floor.policy.sequence, sha256: floor.envelopeSha256, signerKeyIds: [...floor.signerKeyIds] } : null;
  return { workspace: value,
    ...(Array.isArray(mcpServers) && mcpReviewedBeforePinning.length ? { mcpReviewedBeforePinning } : {}),
    context: { folderTrustReason: (verdict as { reason: string } | null)?.reason ?? null, managedFloor,
    skillPaths: offered.map(skill => ({ name: skill.name, sourcePath: skill.sourcePath })), unreadable,
    inputs: { skillRoots: [...roots], amcHome: sources.amcHome ?? null } } };
}

let defaultApprovalCache: string | null = null;
/** Digest of AMC's default approval policy in the canonical form `structuredFileDigest` gives the file `initApprovalPolicy` writes. */
function defaultApprovalDigest(): string {
  return defaultApprovalCache ??= sha256Hex(canonicalize(defaultApprovalPolicy()));
}
