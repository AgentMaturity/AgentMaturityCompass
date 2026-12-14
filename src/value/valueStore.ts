import { basename, dirname, join } from "node:path";
import { readContainedStream, recordDirectory } from "../utils/containedFs.js";
import { readdirSync, readFileSync } from "node:fs";
import YAML from "yaml";
import { pathExists, readUtf8 } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { captureOrgPairsAuthority, captureOrgPairs, assertOrgPairsCurrent, orgPairBytes, publishOrgPairs, publishOrgPairsAsync, prepareOrgPairsAsync, type OrgPairsOptions, type OrgPairsSnapshot } from "../org/preparedOrgPairs.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { captureValuePairs } from "./valueHistory.js";
export { appendValueEvents, appendValueEventsAsync, captureValuePairs, readValueEvents, valueEventsDir } from "./valueHistory.js";
import { isRecordName } from "../utils/pathSafety.js";
import {
  defaultValuePolicy,
  defaultValueSchedulerState,
  valuePolicySchema,
  valueSchedulerStateSchema,
  type ValuePolicy,
  type ValueSchedulerState
} from "./valuePolicySchema.js";
import { valueContractSchema, type ValueContract } from "./valueContracts.js";
import { valueReportSchema, valueSnapshotSchema, type ValueReport, type ValueSnapshot } from "./valueSchema.js";

function valueRoot(workspace: string): string {
  return join(workspace, ".amc", "value");
}

export function valuePolicyPath(workspace: string): string {
  return join(valueRoot(workspace), "policy.yaml");
}

export function valuePolicySigPath(workspace: string): string {
  return `${valuePolicyPath(workspace)}.sig`;
}

export function valueContractsDir(workspace: string): string {
  return join(valueRoot(workspace), "contracts");
}

export function valueWorkspaceContractPath(workspace: string): string {
  return join(valueContractsDir(workspace), "workspace.yaml");
}

type ValueScope = ValueContract["valueContract"]["scope"];
type ContractRequest = { workspace: string; scope?: ValueScope; agentId?: string | null };
const workspaceScope = { type: "WORKSPACE", id: "workspace" } as const;

function requestedContract(params: ContractRequest): ValueScope {
  if (params.scope && params.agentId != null) throw new Error("Ambiguous value contract scope");
  return params.scope ?? (params.agentId == null ? workspaceScope : { type: "AGENT", id: params.agentId });
}

export function valueContractPath(workspace: string, scope: ValueScope): string {
  if (scope.type === "WORKSPACE" && scope.id === "workspace") return valueWorkspaceContractPath(workspace);
  if (scope.type !== "AGENT" && scope.type !== "NODE") throw new Error("Invalid value contract scope");
  if (!isRecordName(scope.id) || !isRecordName(`${scope.id}.yaml`)) throw new Error("path escapes the value contracts folder");
  return join(valueContractsDir(workspace), scope.type === "NODE" ? "nodes" : "agents", `${scope.id}.yaml`);
}

export function valueAgentContractPath(workspace: string, agentId: string): string {
  return valueContractPath(workspace, { type: "AGENT", id: agentId });
}

function checkedContract(input: unknown, scope: ValueScope) {
  const contract = valueContractSchema.parse(input);
  const target = contract.valueContract.scope;
  if (target.type !== scope.type || target.id !== scope.id)
    throw new Error("VALUE_CONTRACT_UNTRUSTED:contract does not match the requested scope");
  return contract;
}

/** Nodes may inherit only if both their files are absent. Guard that absence through publication. */
export function captureValueContract(params: ContractRequest, extra: string[] = []) {
  const { workspace } = params;
  const scope = requestedContract(params), direct = valueContractPath(workspace, scope);
  const inherited = valueWorkspaceContractPath(workspace);
  const captured = captureValuePairs(workspace, [...extra, direct, ...(scope.type === "NODE" ? [inherited] : [])]);
  const fallback = scope.type === "NODE" && orgPairBytes(captured, direct) === null && orgPairBytes(captured, direct + ".sig") === null;
  const path = fallback ? inherited : direct, sigPath = path + ".sig";
  const bytes = orgPairBytes(captured, path), sidecar = orgPairBytes(captured, sigPath);
  if (bytes === null) throw new Error("value contract missing");
  const verdict = sidecar === null ? { valid: false, reason: "signature missing" }
    : verifyAuditorSignatureBytes(workspace, "BUNDLE", bytes, sidecar);
  const contract = checkedContract(YAML.parse(bytes.toString("utf8")), fallback ? workspaceScope : scope);
  return { captured, contract, digest: sha256Hex(bytes),
    signature: { ...verdict, absent: false, signatureExists: sidecar !== null, path, sigPath } };
}

export function valueSnapshotsDir(workspace: string): string {
  return join(valueRoot(workspace), "snapshots");
}

export function valueReportsDir(workspace: string): string {
  return join(valueRoot(workspace), "reports");
}

export function valueSchedulerPath(workspace: string): string {
  return join(valueRoot(workspace), "scheduler.json");
}

/**
 * The scope's folder under `base`. A node or agent id must name one folder directly inside the folder of its own type,
 * unchanged by resolution, so it can neither leave the store, name another type's folder, alias another scope's folder
 * nor nest inside it.
 */
function scopeFolder(base: string, scope: { type: "WORKSPACE" | "NODE" | "AGENT"; id: string }): string {
  if (scope.type === "WORKSPACE") {
    return join(base, "workspace");
  }
  const typeDir = join(base, scope.type === "AGENT" ? "agents" : "nodes");
  if (!isRecordName(scope.id)) throw new Error("path escapes the value scope folder");
  return join(typeDir, scope.id);
}

export function valueSnapshotLatestPath(workspace: string, scope: { type: "WORKSPACE" | "NODE" | "AGENT"; id: string }): string {
  return join(scopeFolder(valueSnapshotsDir(workspace), scope), "latest.json");
}

function valueReportPath(workspace: string, scope: { type: "WORKSPACE" | "NODE" | "AGENT"; id: string }, ts: number): string {
  return join(scopeFolder(valueReportsDir(workspace), scope), `${ts}.json`);
}

export function initValuePolicy(workspace: string): {
  path: string;
  sigPath: string;
  policy: ValuePolicy;
} {
  const policy = defaultValuePolicy();
  const saved = saveValuePolicy(workspace, policy);
  return {
    ...saved,
    policy
  };
}

export function loadValuePolicy(workspace: string): ValuePolicy {
  const path = valuePolicyPath(workspace);
  if (!pathExists(path)) {
    return initValuePolicy(workspace).policy;
  }
  return valuePolicySchema.parse(YAML.parse(readUtf8(path)) as unknown);
}

export function saveValuePolicy(workspace: string, policy: ValuePolicy): { path: string; sigPath: string } {
  return publishOrgPairs(workspace, [{ path: valuePolicyPath(workspace), bytes: Buffer.from(YAML.stringify(valuePolicySchema.parse(policy))) }])[0]!;
}

export function verifyValuePolicySignature(workspace: string) {
  return verifyValuePair(workspace, valuePolicyPath(workspace));
}

function contractWrite(params: ContractRequest & { contract: ValueContract }) {
  const scope = requestedContract(params);
  const path = valueContractPath(params.workspace, scope);
  return { path, bytes: Buffer.from(YAML.stringify(checkedContract(params.contract, scope))) };
}

export function saveValueContract(params: ContractRequest & { contract: ValueContract }): { path: string; sigPath: string } {
  return publishOrgPairs(params.workspace, [contractWrite(params)])[0]!;
}

export function loadValueContract(params: ContractRequest): ValueContract {
  const { contract, signature } = captureValueContract(params);
  if (!signature.valid) throw new Error("VALUE_CONTRACT_UNTRUSTED:invalid contract signature");
  return contract;
}

export function verifyValueContractSignature(params: ContractRequest) {
  const scope = requestedContract(params), path = valueContractPath(params.workspace, scope);
  return verifyValuePair(params.workspace, path, body => { checkedContract(YAML.parse(body.toString("utf8")), scope); });
}

export function saveValueSnapshot(workspace: string, snapshot: ValueSnapshot): { path: string; sigPath: string; sha256: string } {
  const normalized = valueSnapshotSchema.parse(snapshot), path = valueSnapshotLatestPath(workspace, normalized.scope), payload = JSON.stringify(normalized, null, 2);
  return { ...publishOrgPairs(workspace, [{ path, bytes: Buffer.from(payload) }])[0]!, sha256: sha256Hex(payload) };
}

function sameSnapshotScope(snapshot: ValueSnapshot, requested: { type: string; id: string }): boolean {
  return snapshot.scope.type === requested.type && snapshot.scope.id === requested.id;
}

export function loadValueSnapshot(workspace: string, scope: { type: "WORKSPACE" | "NODE" | "AGENT"; id: string }): ValueSnapshot | null {
  const path = valueSnapshotLatestPath(workspace, scope);
  let bytes: Buffer | null;
  try {
    const dir = recordDirectory(workspace, dirname(path));
    bytes = dir ? readContainedStream(dir, basename(path), fd => readFileSync(fd)) : null;
  } catch { return null; }
  if (!bytes) return null;
  const snapshot = valueSnapshotSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
  return sameSnapshotScope(snapshot, scope) ? snapshot : null;
}

/**
 * The latest value snapshot from one capture: the signature verified over those bytes, the same bytes parsed, and the
 * body's scope equal to the one asked for (a signed snapshot copied from another scope is refused). Null on any failure.
 */
export function captureValueSnapshot(workspace: string, scope: ValueSnapshot["scope"]) {
  const path = valueSnapshotLatestPath(workspace, scope);
  const captured = captureValuePairs(workspace, [path]);
  const body = orgPairBytes(captured, path), signature = orgPairBytes(captured, `${path}.sig`);
  if (body === null && signature === null) return { captured, snapshot: null };
  if (body === null || signature === null || !verifyAuditorSignatureBytes(workspace, "BUNDLE", body, signature).valid)
    throw new Error("Invalid value snapshot signature");
  const snapshot = valueSnapshotSchema.parse(JSON.parse(body.toString("utf8")) as unknown);
  if (!sameSnapshotScope(snapshot, scope)) throw new Error("Value snapshot belongs to a different scope");
  return { captured, snapshot };
}

export function loadVerifiedValueSnapshot(workspace: string, scope: ValueSnapshot["scope"]): ValueSnapshot | null {
  try { return captureValueSnapshot(workspace, scope).snapshot; }
  catch { return null; }
}

export function verifyValueSnapshotSignature(workspace: string, scope: ValueSnapshot["scope"]) {
  const path = valueSnapshotLatestPath(workspace, scope);
  const paths = { path, sigPath: `${path}.sig` };
  try {
    const { snapshot } = captureValueSnapshot(workspace, scope);
    if (!snapshot) return { ...paths, valid: false, absent: true, signatureExists: false, reason: "snapshot missing" };
    return { ...paths, valid: true, absent: false, signatureExists: true, reason: null };
  } catch {
    return { ...paths, valid: false, absent: false, signatureExists: false, reason: "invalid value snapshot or scope" };
  }
}

export function listValueReports(workspace: string, scope: ValueScope): ValueReport[] {
  const dir = recordDirectory(workspace, scopeFolder(valueReportsDir(workspace), scope));
  if (!dir) return [];
  const files = new Set(readdirSync(dir).filter(name => /\.json(?:\.sig)?$/.test(name)).map(name => name.replace(/\.sig$/, "")));
  return [...files].map(name => {
    if (!/^\d+\.json$/.test(name)) throw new Error("Invalid value report name");
    const path = join(dir, name);
    const captured = captureValuePairs(workspace, [path]);
    const bytes = orgPairBytes(captured, path), sidecar = orgPairBytes(captured, path + ".sig");
    if (!bytes || !sidecar || !verifyAuditorSignatureBytes(workspace, "BUNDLE", bytes, sidecar).valid)
      throw new Error("Invalid value report signature");
    const report = valueReportSchema.parse(JSON.parse(bytes.toString("utf8")));
    if (name !== `${report.generatedTs}.json` || report.scope.type !== scope.type || report.scope.id !== scope.id ||
        !sameSnapshotScope(report.snapshot, scope) || report.windowDays !== report.snapshot.baselines.windowDays)
      throw new Error("Value report does not match its scope or period");
    return report;
  }).sort((a, b) => a.generatedTs - b.generatedTs);
}

export function loadValueSchedulerState(workspace: string): ValueSchedulerState {
  const path = valueSchedulerPath(workspace);
  if (!pathExists(path)) {
    return defaultValueSchedulerState();
  }
  return valueSchedulerStateSchema.parse(JSON.parse(readUtf8(path)) as unknown);
}

export function saveValueSchedulerState(workspace: string, state: ValueSchedulerState): { path: string; sigPath: string } {
  return publishOrgPairs(workspace, [{ path: valueSchedulerPath(workspace), bytes: Buffer.from(JSON.stringify(valueSchedulerStateSchema.parse(state), null, 2)) }])[0]!;
}

export function verifyValueSchedulerSignature(workspace: string) {
  const pair = verifyValuePair(workspace, valueSchedulerPath(workspace));
  return pair.absent ? { ...pair, valid: true, reason: null } : pair;
}

/** A pair is absent only when both files are missing and the directory chain is safe. */
function verifyValuePair(workspace: string, path: string, checkBody?: (body: Buffer) => void) {
  const sigPath = `${path}.sig`;
  try {
    const pair = captureValuePairs(workspace, [path]);
    const body = orgPairBytes(pair, path), sidecar = orgPairBytes(pair, sigPath);
    const verdict = body === null || sidecar === null ? { valid: false, reason: body === null ? "file missing" : "signature missing" }
      : verifyAuditorSignatureBytes(workspace, "BUNDLE", body, sidecar);
    if (body !== null && verdict.valid) checkBody?.(body);
    return { ...verdict, absent: body === null && sidecar === null, signatureExists: sidecar !== null, path, sigPath };
  } catch {
    return { valid: false, absent: false, signatureExists: false, reason: "invalid value signed pair", path, sigPath };
  }
}

async function saveValuePolicyAsync(workspace: string, policy: ValuePolicy, options: OrgPairsOptions = {}, previous?: OrgPairsSnapshot) {
  return (await publishOrgPairsAsync(workspace, [{ path: valuePolicyPath(workspace), bytes: Buffer.from(YAML.stringify(valuePolicySchema.parse(policy))) }], options, previous))[0]!;
}
async function initValuePolicyAsync(workspace: string, options: OrgPairsOptions = {}) {
  const policy = defaultValuePolicy(), saved = await saveValuePolicyAsync(workspace, policy, options); return { ...saved, policy };
}
export async function loadValuePolicyAsync(workspace: string, options: OrgPairsOptions = {}): Promise<ValuePolicy> {
  if (!pathExists(valuePolicyPath(workspace))) return (await initValuePolicyAsync(workspace, options)).policy;
  return loadValuePolicy(workspace);
}
export async function saveValueSchedulerStateAsync(workspace: string, state: ValueSchedulerState, options: OrgPairsOptions = {}, previous?: OrgPairsSnapshot) {
  return (await publishOrgPairsAsync(workspace, [{ path: valueSchedulerPath(workspace), bytes: Buffer.from(JSON.stringify(valueSchedulerStateSchema.parse(state), null, 2)) }], options, previous))[0]!;
}
/** The initializer signs all three exact legacy BUNDLE payloads before replacing its first pair. */
export async function initValueFilesRunAsync(workspace: string, contract: ValueContract, options: OrgPairsOptions = {}) {
  const policy = defaultValuePolicy();
  const paths = [valuePolicyPath(workspace), valueWorkspaceContractPath(workspace), valueSchedulerPath(workspace)], previous = captureOrgPairs(paths), scheduler = loadValueSchedulerState(workspace);
  assertOrgPairsCurrent(previous);
  const bytes = [YAML.stringify(valuePolicySchema.parse(policy)), YAML.stringify(checkedContract(contract, workspaceScope)), JSON.stringify(valueSchedulerStateSchema.parse(scheduler), null, 2)];
  const prepared = await prepareOrgPairsAsync(workspace, paths.map((path, index) => ({ path, bytes: Buffer.from(bytes[index]!) })), options, previous), saved = prepared.publish();
  return { result: { policy: { ...saved[0]!, policy }, workspaceContract: saved[1]!, scheduler: saved[2]! }, assertCurrent: prepared.assertCurrent };
}

/** Internal preparations keep their original signer gate available to actual compound callers. */
export async function prepareValuePolicyAsync(workspace: string, policy: ValuePolicy, options: OrgPairsOptions = {}) {
  const bytes = Buffer.from(YAML.stringify(valuePolicySchema.parse(policy)));
  const prepared = await prepareOrgPairsAsync(workspace, [{ path: valuePolicyPath(workspace), bytes }], options);
  return { assertCurrent: prepared.assertCurrent, sha256: sha256Hex(bytes), publish: () => prepared.publish()[0]! };
}
export async function prepareValueContractAsync(params: ContractRequest & { contract: ValueContract }, options: OrgPairsOptions = {}) {
  const prepared = await prepareOrgPairsAsync(params.workspace, [contractWrite(params)], options);
  return { assertCurrent: prepared.assertCurrent, publish: () => prepared.publish()[0]! };
}

export async function prepareValueSnapshotAsync(workspace: string, snapshot: ValueSnapshot, options: OrgPairsOptions = {}, previous?: OrgPairsSnapshot) {
  const normalized = valueSnapshotSchema.parse(snapshot), path = valueSnapshotLatestPath(workspace, normalized.scope), payload = JSON.stringify(normalized, null, 2);
  const prepared = await prepareOrgPairsAsync(workspace, [{ path, bytes: Buffer.from(payload) }], options, previous);
  return { assertCurrent: prepared.assertCurrent, publish: () => ({ ...prepared.publish()[0]!, sha256: sha256Hex(payload) }) };
}
export async function prepareValueReportAsync(workspace: string, report: ValueReport, options: OrgPairsOptions = {}) {
  const normalized = valueReportSchema.parse(report), path = valueReportPath(workspace, normalized.scope, normalized.generatedTs), payload = JSON.stringify(normalized, null, 2);
  const prepared = await prepareOrgPairsAsync(workspace, [{ path, bytes: Buffer.from(payload) }], options);
  return { assertCurrent: prepared.assertCurrent, publish: () => ({ ...prepared.publish()[0]!, sha256: sha256Hex(payload) }) };
}

/** Read-only health/readiness path: missing policy never creates signed state before authorization. */
export function loadValuePolicyReadOnly(workspace: string): ValuePolicy {
  return valuePolicySchema.parse(YAML.parse(readUtf8(valuePolicyPath(workspace))) as unknown);
}

/** Retain an actual missing-policy initialization gate through the caller's later real output. */
export async function loadValuePolicyAttemptAsync(workspace: string, options: OrgPairsOptions = {}) {
  const original = captureOrgPairsAuthority(workspace, options.beforePublish);
  if (pathExists(valuePolicyPath(workspace))) return { policy: loadValuePolicyReadOnly(workspace), assertCurrent: original };
  const policy = defaultValuePolicy(), prepared = await prepareValuePolicyAsync(workspace, policy, { ...options, beforePublish: original }); prepared.publish();
  return { policy, assertCurrent: prepared.assertCurrent };
}
