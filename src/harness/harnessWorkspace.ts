/**
 * HP-35: the workspace half of the harness record, read from the workspace and this machine as a session composed now
 * would see them. Read-only: nothing here records consent, trust or a review (folder trust is read with
 * `folderContentVerdict`, never `admitFolderContent`). A component that cannot be read becomes `{ unreadable: <code> }`
 * in the record, so the failure is visible in the digest and in `amc harness show`, and never refuses a session.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentDefinitionsDigest, readWorkspaceAgentDefinitions } from "../agent/agentDefinitions.js";
import { activeControlPlan } from "../catalog/compiler/activate.js";
import { buildEnforceResourceManifest } from "../enforce/resourceManifest.js";
import { loadNativeCommandHooks } from "../extensions/nativeCommandHookConfig.js";
import { managedExtensionRefusal } from "../managed/managedFloor.js";
import { loadManagedState, type ManagedState } from "../managed/managedPolicy.js";
import { listScopedMcpConfigs, scopedMcpDirs } from "../mcp/mcpScopes.js";
import { loadInstructionFiles } from "../prompt/context/instructionFiles.js";
import { nativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { folderContentVerdict } from "../security/workspaceTrust.js";
import { governedSkillCatalog } from "../skills/skillTiers.js";
import { workspaceSkillRoots } from "../skills/skillTurn.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { amcVersion } from "../version.js";
import type { WorkspaceHarness } from "./harnessRecord.js";

type Unreadable = { unreadable: string };

/** Unhashed context recorded beside the record: what a person needs to find things, which differs between machines. */
export interface WorkspaceHarnessContext {
  readonly managedFloor: { readonly sequence: number; readonly sha256: string; readonly signerKeyIds: readonly string[] } | null;
  readonly skillPaths: readonly { readonly name: string; readonly sourcePath: string }[];
  /** Components that could not be read, with the error code (never the message, which may hold a path). */
  readonly unreadable: readonly { readonly component: string; readonly code: string }[];
}

const slash = (path: string): string => path.replaceAll("\\", "/");

/** Bytes of a workspace file, as hex SHA-256; null when the file does not exist. */
function fileSha256(workspace: string, rel: string): string | null {
  try {
    return sha256Hex(readFileSync(join(workspace, rel)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The floor's rules without its sequence and dates, so a re-signed copy of the same rules (an MDM refresh) is the same harness. */
export function floorComponent(state: ManagedState): WorkspaceHarness["managedFloor"] {
  if (state.state !== "active") return { state: state.state, policyId: null, rulesSha256: null };
  const { sequence: _sequence, issuedAt: _issuedAt, expiresAt: _expiresAt, ...rules } = state.policy;
  return { state: "active", policyId: state.policy.policyId, rulesSha256: sha256Hex(canonicalize(rules)) };
}

function hooksComponent(workspace: string, trusted: boolean, floor: ManagedState): WorkspaceHarness["hooks"] {
  if (!trusted) return { active: false, status: "folder-not-trusted", trustMark: null };
  if (managedExtensionRefusal(floor, "workspaceCommandHooks") !== null) return { active: false, status: "turned-off-by-floor", trustMark: null };
  const load = loadNativeCommandHooks(workspace);
  // Only hooks that run shape the agent; an untrusted or invalid file is named by its status, not its bytes.
  return load.status === "trusted" ? { active: true, status: "trusted", trustMark: load.mark } : { active: false, status: load.status, trustMark: null };
}

function skillsComponent(workspace: string, trusted: boolean): { value: WorkspaceHarness["skills"]; paths: WorkspaceHarnessContext["skillPaths"] } {
  // The roots a session's toolset reads by default, without asking for consent here (workspaceSkillRoots would).
  const roots = trusted ? workspaceSkillRoots(workspace, undefined, { ignoreFolderTrust: true }) : [];
  const skills = governedSkillCatalog(roots).skills;
  return { value: skills.map(skill => ({ name: skill.name, tier: skill.governance.tier, scope: skill.governance.scope,
    sha256: skill.digest, treeSha256: skill.governance.treeSha256 })), paths: skills.map(skill => ({ name: skill.name, sourcePath: skill.sourcePath })) };
}

function instructionFilesComponent(workspace: string, trusted: boolean): WorkspaceHarness["instructionFiles"] {
  if (!trusted) return [];
  return loadInstructionFiles({ workspace, workspaceOnly: true }).included.map(file => ({ path: slash(file.candidate.displayPath), sha256: file.sha256,
    imports: file.imports.map(one => ({ path: slash(one.displayPath), sha256: one.sha256 })) }));
}

function mcpComponent(workspace: string, trusted: boolean): WorkspaceHarness["mcpServers"] {
  // A folder this machine has not trusted contributes no project server (HP-19); the person's own servers still count.
  return listScopedMcpConfigs(workspace, scopedMcpDirs(workspace)).entries.filter(entry => trusted || entry.scope === "user")
    .map(entry => ({ scope: entry.scope, id: entry.id, sha256: entry.sha256 }));
}

function compiledPolicyComponent(workspace: string): WorkspaceHarness["compiledPolicy"] {
  const plan = activeControlPlan(workspace);
  return plan === null ? null : { policyDigest: plan.runtimePolicy.policyDigest, planDigest: plan.digest };
}

/** Reads the workspace half of the record and its unhashed context. Never throws for one component. */
export function readWorkspaceHarness(workspace: string, agentId: string): { workspace: WorkspaceHarness; context: WorkspaceHarnessContext } {
  const unreadable: { component: string; code: string }[] = [];
  const read = <T>(component: string, fn: () => T): T | Unreadable => {
    try {
      return fn();
    } catch (error) {
      const code = String((error as { code?: unknown }).code ?? "error").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 48);
      unreadable.push({ component, code });
      return { unreadable: code || "error" };
    }
  };
  const verdict = read("folderTrust", () => folderContentVerdict(workspace));
  const trusted = !("unreadable" in verdict) && verdict.loaded;
  const floor = loadManagedState();
  const skills = read("skills", () => skillsComponent(workspace, trusted));
  const value: WorkspaceHarness = {
    amcVersion,
    folderTrust: "unreadable" in verdict ? verdict : { trusted: verdict.loaded, reason: verdict.reason },
    instructionFiles: read("instructionFiles", () => instructionFilesComponent(workspace, trusted)),
    hooks: read("hooks", () => hooksComponent(workspace, trusted, floor)),
    skills: "unreadable" in skills ? skills : skills.value,
    toolsConfig: read("toolsConfig", () => {
      const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
      return { sha256: snapshot.digestSha256 ?? null, signed: snapshot.signatureValid };
    }),
    actionPolicy: read("actionPolicy", () => fileSha256(workspace, ".amc/action-policy.yaml")),
    approvalPolicy: read("approvalPolicy", () => fileSha256(workspace, ".amc/approval-policy.yaml")),
    budgets: read("budgets", () => fileSha256(workspace, ".amc/budgets.yaml")),
    compiledPolicy: read("compiledPolicy", () => compiledPolicyComponent(workspace)),
    managedFloor: floorComponent(floor),
    mcpServers: read("mcpServers", () => mcpComponent(workspace, trusted)),
    subagents: read("subagents", () => agentDefinitionsDigest(readWorkspaceAgentDefinitions(workspace).definitions)),
    // ponytail: the Enforce manifest digests every agent resource folder, datasets included; a per-kind digest if that grows slow.
    agentResources: read("agentResources", () => buildEnforceResourceManifest({ workspace, agentId }).resourcesSha256),
    sandbox: read("sandbox", () => nativeShellReadiness(workspace).decision)
  };
  const managedFloor = floor.state === "active" ? { sequence: floor.policy.sequence, sha256: floor.envelopeSha256, signerKeyIds: [...floor.signerKeyIds] } : null;
  return { workspace: value, context: { managedFloor, skillPaths: "unreadable" in skills ? [] : skills.paths, unreadable } };
}
