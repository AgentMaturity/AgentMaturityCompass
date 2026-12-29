/**
 * Trust on first use for workspace configuration (SH-SANDBOX-07).
 *
 * A workspace signs its own `.amc` with its own key set, and a repository can ship both. Cloning it and running a
 * native agent session would apply its signed `tools.yaml` (shell write grants, egress hosts, read-deny, binaries)
 * and its signed presets with the operator's rights. The key set itself is already adopted on first use by
 * `keyset.ts` (a machine-local high-water record; a later fork or rollback is refused there). What was missing is
 * CONSENT before that adoption counts for a session. This module adds it, on top of the existing anchoring:
 *
 * - a key set this machine committed (`keysetAnchoring` = `committed`: `amc init` or a key rotation ran here) is the
 *   operator's own work and needs no record;
 * - a workspace with no signer (no key set, and no legacy role key the config-signature purpose falls back to) has
 *   nothing signed that could verify, so there is nothing to trust;
 * - otherwise a consent record in `<AMC home>/state/workspace-trust.json` must name this workspace (by the digest of
 *   its real path, never an id read from its files), its signer (the key-set digest, or the fingerprint of the legacy
 *   config-signature key a 1.x-layout workspace verifies with), its signed `tools.yaml` digest and its signed presets
 *   (`agents.yaml`, which choose approval gates and delegate providers). A changed signer, tools policy or preset file
 *   is a changed surface: the session is refused until the operator trusts it again.
 *
 * Asking for the verdict takes no key set over: the machine-local record above is written with the consent.
 *
 * Every entry checks before the vault is unlocked, so a refused run never migrates a 1.x vault (which would commit a
 * key set here and count as the operator's own); only an explicit vault command in that workspace does.
 *
 * The record is outside every workspace (a workspace writer cannot grant itself trust), 0600, written atomically. An
 * unreadable or malformed store refuses every workspace until `amc trust workspace --repair-store` moves it aside:
 * fail closed, with a named recovery. Consent comes only from the operator: `amc trust workspace`, `--trust-workspace`
 * on the CLI and ACP, `trustWorkspace` on the SDK, or `AMC_TRUST_WORKSPACE=1` for a headless host. Never from a file in
 * the workspace.
 */
import { agentMarker } from "../vault/operatorContext.js";
import { getMode } from "../mode/mode.js";
import { managedRequiresPersonConsent, managedSessionRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import type { ProjectEnvSkip } from "../credentials/credentialsSnapshot.js";
import { keysetAnchoring, keysetIdentity } from "../keys/keyset.js";
import { withEphemeralHighWater, workspaceScope } from "../keys/highWater.js";
import { getSigningPublicKeyPem } from "../keys/signingKeys.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { readPresets } from "../presets/agentPresets.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { verifyAmcConfigSignature } from "../config/amcConfigSignature.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";

export const TRUST_WORKSPACE_ENV = "AMC_TRUST_WORKSPACE";
const STORE_REL = "state/workspace-trust.json";
const MAX_BYTES = 4 * 1024 * 1024;

export type TrustConsentSource = "command" | "cli-flag" | "acp-flag" | "sdk-option" | "env";

const recordSchema = z.strictObject({
  realpath: z.string().min(1),
  /** The key set's digest, or (generation 0) the fingerprint of the legacy config-signature public key. */
  keysetSha256: z.string().regex(/^[0-9a-f]{64}$/),
  keysetGeneration: z.number().int().nonnegative(),
  /** null: the workspace had no verifiable signed tools policy when trusted. */
  toolsDigestSha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  /** The verified `.amc/agents.yaml` (presets choose gates and delegate providers); null when none verified. Absent in a record written before presets were bound, which then reads as changed. */
  presetsDigestSha256: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
  trustedAt: z.iso.datetime(),
  by: z.enum(["command", "cli-flag", "acp-flag", "sdk-option", "env"])
});
const storeSchema = z.strictObject({
  type: z.literal("amc.workspace-trust"),
  version: z.literal(1),
  workspaces: z.record(z.string().regex(/^[0-9a-f]{16}$/), recordSchema)
});
export type WorkspaceTrustRecord = z.infer<typeof recordSchema>;
type Store = z.infer<typeof storeSchema>;

export interface TrustOptions { readonly env?: NodeJS.ProcessEnv; readonly amcHome?: string }
const homeOf = (opts: TrustOptions): string => opts.amcHome ?? resolveAmcHome({ env: opts.env });

/** What the workspace's signed configuration would apply, for the refusal text and the record. */
export interface WorkspaceTrustSurface {
  /** Who signs it: its key set, or the legacy role key a 1.x layout verifies with (generation 0). */
  readonly signer: { readonly kind: "key-set" | "legacy-role-key"; readonly generation: number; readonly sha256: string } | null;
  readonly toolsDigestSha256: string | null;
  readonly toolsSummary: string;
  /** The signed agent presets (`.amc/agents.yaml`): the verified file's digest and how many it defines; null when none verifies. */
  readonly presets: { readonly sha256: string; readonly count: number } | null;
}

export type WorkspaceTrustVerdict =
  | { readonly state: "trusted"; readonly reason: "committed-keys" | "no-signer" | "consented"; readonly record: WorkspaceTrustRecord | null }
  | { readonly state: "first-use"; readonly surface: WorkspaceTrustSurface }
  | { readonly state: "changed"; readonly changed: readonly ("key-set" | "tools-policy" | "presets")[]; readonly record: WorkspaceTrustRecord; readonly surface: WorkspaceTrustSurface }
  | { readonly state: "refused"; readonly reason: string };

function readStore(opts: TrustOptions): Store | null | "corrupt" {
  const bytes = readContainedOrNull(homeOf(opts), STORE_REL, MAX_BYTES);
  if (bytes === null) return null;
  try {
    return storeSchema.parse(parseCanonicalJson(bytes));
  } catch {
    return "corrupt";
  }
}

/** The folders with a record of trust on this machine, the newest first; null when the store cannot be read. `scope` names one without its path. */
export function trustedFolders(opts: TrustOptions = {}): readonly { readonly scope: string; readonly folder: string; readonly since: string }[] | null {
  const store = readStore(opts);
  if (store === "corrupt" || readUnconsented(opts) === "corrupt") return null;
  return Object.entries(store?.workspaces ?? {}).map(([scope, { realpath, trustedAt }]) => ({ scope, folder: realpath, since: trustedAt }))
    .sort((one, two) => two.since.localeCompare(one.since));
}

function realWorkspace(workspace: string): string {
  try { return realpathSync(workspace); } catch { return resolve(workspace); }
}

/**
 * The signer, decided from what can verify, not from keyset.json alone: without a key set, signature verification falls
 * back to `.amc/keys/<role>_ed25519.pub` (src/keys/signingKeys.ts), so a repository shipping a 1.x layout with a
 * tools.yaml signed by its auditor key verifies too. That key's fingerprint is then the identity consent binds.
 */
function workspaceSigner(workspace: string): WorkspaceTrustSurface["signer"] {
  const keyset = keysetIdentity(workspace);
  if (keyset !== null) return { kind: "key-set", ...keyset };
  try {
    return { kind: "legacy-role-key", generation: 0, sha256: sha256Hex(getSigningPublicKeyPem(workspace, "config-signature")) };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Missing public key")) return null;
    throw error;
  }
}

/** The surface a session would apply: the signer and the signed tools policy, summarised without paths. */
function workspaceTrustSurface(workspace: string): WorkspaceTrustSurface {
  const signer = workspaceSigner(workspace);
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
  const tools = snapshot.signatureValid ? snapshot.config?.tools.allowedTools ?? [] : [];
  const shell = tools.find(tool => tool.name === "bash");
  const grants = shell?.nativeSandbox;
  const parts = [`${tools.length} signed tool${tools.length === 1 ? "" : "s"}`];
  if (grants) {
    parts.push(`shell write grants: ${grants.writableDirectories.length}`);
    if (grants.egress?.allowHosts.length) parts.push(`shell egress hosts: ${grants.egress.allowHosts.length}`);
    if (grants.remote) parts.push(`shell remote backend: ${grants.remote.backend}`);
  }
  if (shell?.allow?.binariesAllowlist?.length) parts.push(`shell binaries: ${shell.allow.binariesAllowlist.length}`);
  const read = readPresets(workspace);
  return { signer, toolsDigestSha256: snapshot.signatureValid ? snapshot.digestSha256 : null,
    toolsSummary: snapshot.signatureValid ? parts.join(", ") : "no verifiable signed tools policy (every tool denied)",
    presets: read.ok && read.sha256 !== null ? { sha256: read.sha256, count: read.presets.length } : null };
}

/** The surface of a key set this machine never saw, read against a copy of its marks, so that only the consent (`trustWorkspace`) adopts it. */
function surfaceBeforeConsent(workspace: string): WorkspaceTrustSurface {
  if (keysetAnchoring(workspace).state !== "none" || keysetIdentity(workspace) === null) return workspaceTrustSurface(workspace);
  let copy: string;
  try { copy = mkdtempSync(join(tmpdir(), "amc-look-")); } catch { return workspaceTrustSurface(workspace); } // A machine without a place for copies still gets its verdict.
  try { return withEphemeralHighWater(copy, () => workspaceTrustSurface(workspace)); } finally { rmSync(copy, { recursive: true, force: true }); }
}

/** How this machine holds the workspace's configuration. Never throws on a bad store: that is the `refused` verdict. */
export function workspaceTrustVerdict(workspace: string, opts: TrustOptions = {}): WorkspaceTrustVerdict {
  // HP-22: under an organisation floor that requires a person's consent, keys made here and "nothing signed" trust nothing.
  const personConsent = managedRequiresPersonConsent(loadManagedState());
  let surface: WorkspaceTrustSurface;
  try {
    if (!personConsent && keysetAnchoring(workspace).state === "committed") return { state: "trusted", reason: "committed-keys", record: null };
    surface = surfaceBeforeConsent(workspace);
  } catch (error) {
    return { state: "refused", reason: `the workspace's signing keys cannot be read: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (surface.signer === null) return personConsent ? { state: "first-use", surface } : { state: "trusted", reason: "no-signer", record: null };
  const store = readStore(opts);
  if (store === "corrupt") return { state: "refused", reason: `the workspace trust store at ${homeOf(opts)}/${STORE_REL} is unreadable; run \`amc trust workspace --repair-store\` to move it aside, then trust the workspace again` };
  const record = store?.workspaces[workspaceScope(workspace)] ?? null;
  if (record === null) return { state: "first-use", surface };
  const changed: ("key-set" | "tools-policy" | "presets")[] = [];
  if (record.keysetSha256 !== surface.signer.sha256 || record.keysetGeneration !== surface.signer.generation || record.realpath !== realWorkspace(workspace)) changed.push("key-set");
  if (record.toolsDigestSha256 !== surface.toolsDigestSha256) changed.push("tools-policy");
  if (record.presetsDigestSha256 !== (surface.presets?.sha256 ?? null)) changed.push("presets");
  return changed.length === 0 ? { state: "trusted", reason: "consented", record } : { state: "changed", changed, record, surface };
}

function writeStore(opts: TrustOptions, mutate: (store: Store) => Store): Store {
  const home = homeOf(opts);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  ensureContainedDir(home, "state");
  return withControlFileLock({ root: `${home}/state`, name: "workspace-trust", operation: () => {
    const current = readStore(opts);
    if (current === "corrupt") throw new Error(`the workspace trust store at ${home}/${STORE_REL} is unreadable; run \`amc trust workspace --repair-store\` first`);
    const next = storeSchema.parse(mutate(current ?? { type: "amc.workspace-trust", version: 1, workspaces: {} }));
    writeContained(home, STORE_REL, canonicalize(next), 0o600);
    return next;
  } });
}

/** Record the operator's consent for this workspace as it is now. Throws when there is nothing to trust or the store is corrupt. */
export function trustWorkspace(workspace: string, by: TrustConsentSource, opts: TrustOptions = {}): WorkspaceTrustRecord {
  const refusal = personConsentRefusal(workspace, by, opts);
  if (refusal !== null) throw new Error(refusal);
  const surface = workspaceTrustSurface(workspace);
  if (surface.signer === null) throw new Error("this workspace has no signing key, so nothing signed in it can verify; there is nothing to trust");
  const record: WorkspaceTrustRecord = { realpath: realWorkspace(workspace), keysetSha256: surface.signer.sha256, keysetGeneration: surface.signer.generation,
    toolsDigestSha256: surface.toolsDigestSha256, presetsDigestSha256: surface.presets?.sha256 ?? null, trustedAt: new Date().toISOString(), by };
  writeStore(opts, store => ({ ...store, workspaces: { ...store.workspaces, [workspaceScope(workspace)]: record } }));
  return record;
}

/** Remove this workspace's consent record; true when one was there. */
export function revokeWorkspaceTrust(workspace: string, opts: TrustOptions = {}): boolean {
  let removed = false;
  writeStore(opts, store => {
    const scope = workspaceScope(workspace);
    removed = Object.hasOwn(store.workspaces, scope);
    const { [scope]: _gone, ...rest } = store.workspaces;
    return { ...store, workspaces: rest };
  });
  return removed;
}

/** Move an unreadable store aside (never deleted) so a fresh one can be written. Returns where it went, or null when there was none. */
export function repairWorkspaceTrustStore(opts: TrustOptions = {}): string | null {
  if (readStore(opts) !== "corrupt") return null;
  const path = `${homeOf(opts)}/${STORE_REL}`;
  const aside = `${path}.corrupt-${Date.now()}`;
  renameSync(path, aside);
  return aside;
}

/** The consent an operator supplied for this process, if any: a flag beats the environment. */
export function suppliedTrustConsent(flag: TrustConsentSource | undefined, env: NodeJS.ProcessEnv = process.env): TrustConsentSource | null {
  if (flag !== undefined) return flag;
  return env[TRUST_WORKSPACE_ENV]?.trim() === "1" ? "env" : null;
}

/**
 * The one check every native session entry makes before it loads anything the workspace signed. Records consent when
 * the operator supplied it for a first use or a changed surface; refuses otherwise, naming what would be applied and
 * how to trust it.
 */
export type WorkspaceTrustCheck =
  { readonly ok: true; readonly verdict: WorkspaceTrustVerdict; readonly recorded: WorkspaceTrustRecord | null } | { readonly ok: false; readonly reason: string };

/**
 * The pin for a session admitted while no signed tools policy could verify: a digest no file has (finding a preimage of
 * all zeros is infeasible), so a policy signed later is refused for the rest of the session instead of applying (S19b).
 */
export const NO_TOOLS_POLICY_PIN = "0".repeat(64);

function consentedRecord(check: Extract<WorkspaceTrustCheck, { ok: true }>): WorkspaceTrustRecord | null {
  const verdict = check.verdict;
  return check.recorded ?? (verdict.state === "trusted" && verdict.reason === "consented" ? verdict.record : null);
}

/**
 * The signed tools.yaml digest the session is pinned to when it does not rest on keys this machine committed: the one
 * the operator's consent covers, so a tools.yaml re-signed while the session is open (a `git pull` under a long-lived
 * ACP, SDK or Studio session) is refused by the allowlist guard instead of taking effect without re-consent. Consent
 * given while no signed policy verified, and a workspace with no signer at all, pin NO_TOOLS_POLICY_PIN: "no policy at
 * admission" stays "no policy" for the session. Null only for this machine's own workspace (and a refused check).
 */
export function consentedToolsDigest(check: WorkspaceTrustCheck): string | null {
  if (!check.ok) return null;
  const verdict = check.verdict;
  const record = consentedRecord(check);
  if (record !== null) return record.toolsDigestSha256 ?? NO_TOOLS_POLICY_PIN;
  return verdict.state === "trusted" && verdict.reason === "no-signer" ? NO_TOOLS_POLICY_PIN : null;
}

/** Undefined leaves a locally committed workspace unpinned. Null pins the absence of a signed preset file. */
export function consentedPresetsDigest(check: Extract<WorkspaceTrustCheck, { ok: true }>): string | null | undefined {
  if (check.verdict.state === "trusted" && check.verdict.reason === "committed-keys") return undefined;
  return consentedRecord(check)?.presetsDigestSha256 ?? null;
}

export function requireWorkspaceTrust(workspace: string, consent: TrustConsentSource | null, opts: TrustOptions = {}): WorkspaceTrustCheck {
  // HP-22: a refused organisation floor, or unsigned evidence it forbids, stops every native session here.
  const floor = managedSessionRefusal(loadManagedState(), opts.env ?? process.env);
  if (floor !== null) return { ok: false, reason: floor };
  const verdict = workspaceTrustVerdict(workspace, opts);
  if (verdict.state === "first-use" && verdict.surface.signer === null) return unsignedFolderUnderFloor(workspace, consent, opts);
  if (verdict.state === "trusted") {
    // HP-19: consent supplied for a folder trusted only by keys made here also covers its files, once there is a signer.
    if (consent !== null && verdict.reason === "committed-keys") recordFolderConsent(workspace, consent, opts);
    return { ok: true, verdict, recorded: null };
  }
  if (verdict.state === "refused") return { ok: false, reason: `workspace trust: ${verdict.reason}` };
  if (consent !== null) {
    try {
      return { ok: true, verdict, recorded: trustWorkspace(workspace, consent, opts) };
    } catch (error) {
      return { ok: false, reason: `workspace trust could not be recorded: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  const what = verdict.state === "first-use" ? "This machine has not trusted this workspace's configuration before."
    : `This workspace's ${verdict.changed.join(" and ")} changed since this machine trusted it (${verdict.record.trustedAt}).`;
  const signer = verdict.surface.signer!;
  const who = signer.kind === "key-set" ? `key set generation ${signer.generation}` : "legacy signing key (no key set)";
  const presets = verdict.surface.presets === null ? "" : `, ${verdict.surface.presets.count} signed preset${verdict.surface.presets.count === 1 ? "" : "s"}`;
  return { ok: false, reason: `${what} Its signed configuration would apply with your rights: ${who} (${signer.sha256.slice(0, 16)}…), `
    + `${verdict.surface.toolsSummary}${presets}. Review .amc/tools.yaml and .amc/agents.yaml, then trust it with \`amc trust workspace\` (or pass --trust-workspace; `
    + `headless hosts set ${TRUST_WORKSPACE_ENV}=1). A workspace file can never grant this.` };
}

/**
 * HP-22: under an organisation floor that requires a person's consent, the consent must come from a person: never from
 * AMC_TRUST_WORKSPACE=1, a process carrying an agent marker, or a workspace in agent mode (HP-49 is the known limit: a
 * same-user program that hides the markers). Null when the consent may be recorded.
 */
function personConsentRefusal(workspace: string, by: TrustConsentSource, opts: TrustOptions): string | null {
  if (!managedRequiresPersonConsent(loadManagedState())) return null;
  if (by === "env") return `managed-floor: folderTrust.requirePersonConsent is set, so ${TRUST_WORKSPACE_ENV}=1 does not count; a person runs amc trust workspace`;
  if (agentMarker(opts.env ?? process.env) !== null || getMode(workspace) === "agent") {
    return "managed-floor: folderTrust.requirePersonConsent is set, and this process is an agent's; a person runs amc trust workspace";
  }
  return null;
}

/** A folder with no signer under a person-consent floor: it runs only with a person's consent for this run (nothing to record). */
function unsignedFolderUnderFloor(workspace: string, consent: TrustConsentSource | null, opts: TrustOptions): WorkspaceTrustCheck {
  const refusal = consent === null ? "managed-floor: folderTrust.requirePersonConsent is set; a person agrees to run in this folder with --trust-workspace"
    : personConsentRefusal(workspace, consent, opts);
  return refusal === null ? { ok: true, verdict: { state: "trusted", reason: "no-signer", record: null }, recorded: null } : { ok: false, reason: refusal };
}

/**
 * HP-19: may this folder's own files (instruction files, skills, hooks, project MCP servers) load into a native run?
 *
 * Yes when this machine holds a trust record for the folder (written by `amc trust workspace`, `amc init`, the coding
 * setup, `--trust-workspace` or `AMC_TRUST_WORKSPACE=1`), or when the folder's key set was committed here AND its
 * `amc.config.yaml` signature verifies: only `amc init` and its siblings write that file, never the keys a run creates on
 * the spot in a folder it has never seen. Otherwise no. An unreadable store, or a check that throws, is a no (fail closed).
 */
export type FolderContentVerdict =
  | { readonly loaded: true; readonly reason: "consented" | "initialised" }
  | { readonly loaded: false; readonly reason: "not-trusted" | "store-unreadable" };

export function folderContentVerdict(workspace: string, opts: TrustOptions = {}): FolderContentVerdict {
  try {
    const store = readStore(opts);
    if (store === "corrupt") return { loaded: false, reason: "store-unreadable" };
    const record = store?.workspaces[workspaceScope(workspace)];
    if (record !== undefined && record.realpath === realWorkspace(workspace)) return { loaded: true, reason: "consented" };
    // Rule (b) is for folders `amc init` made before HP-19. A folder AMC initialised since without a person's consent
    // (Studio, bootstrap, `amc up`, quickstart, the setup wizard, a non-person `amc init`) is listed and does not get it.
    const unconsented = readUnconsented(opts);
    if (unconsented === "corrupt" || unconsented.includes(workspaceScope(workspace))) return { loaded: false, reason: unconsented === "corrupt" ? "store-unreadable" : "not-trusted" };
    if (!managedRequiresPersonConsent(loadManagedState()) && keysetAnchoring(workspace).state === "committed" && verifyAmcConfigSignature(workspace).valid) return { loaded: true, reason: "initialised" };
  } catch {
    return { loaded: false, reason: "not-trusted" };
  }
  return { loaded: false, reason: "not-trusted" };
}

/**
 * The check every loader of folder files makes. A headless host's `AMC_TRUST_WORKSPACE=1` is recorded here once the
 * folder has a signer (a run makes keys before it composes), so it covers the first run too. Nothing else records.
 */
export function admitFolderContent(workspace: string, opts: TrustOptions = {}): FolderContentVerdict {
  const verdict = folderContentVerdict(workspace, opts);
  if (verdict.loaded || verdict.reason === "store-unreadable") return verdict;
  const consent = suppliedTrustConsent(undefined, opts.env);
  return consent !== null && recordFolderConsent(workspace, consent, opts) ? folderContentVerdict(workspace, opts) : verdict;
}

/**
 * Record consent for the folder as it is now; false when it has no signer yet, the store cannot be written, or the
 * process is an agent's (an agent marker in the environment, or the workspace in agent mode): a tool call or hook never
 * records trust, whatever the entry point (HP-49 is the known limit: a same-user program that hides the markers).
 */
export function recordFolderConsent(workspace: string, by: TrustConsentSource, opts: TrustOptions = {}): boolean {
  if (agentMarker(opts.env ?? process.env) !== null || getMode(workspace) === "agent") return false;
  try {
    const store = readStore(opts);
    if (store === "corrupt") return false;
    if (store?.workspaces[workspaceScope(workspace)] !== undefined) return true;
    trustWorkspace(workspace, by, opts);
    return true;
  } catch {
    return false;
  }
}

const UNCONSENTED_REL = "state/folder-trust-unconsented.json";
const unconsentedSchema = z.strictObject({ type: z.literal("amc.folder-trust-unconsented"), version: z.literal(1),
  workspaces: z.array(z.string().regex(/^[0-9a-f]{16}$/)).max(100_000) });

/** Folders AMC initialised without a person's consent (HP-19); a separate file so the trust store keeps its shape for older CLIs. */
function readUnconsented(opts: TrustOptions): string[] | "corrupt" {
  const bytes = readContainedOrNull(homeOf(opts), UNCONSENTED_REL, MAX_BYTES);
  if (bytes === null) return [];
  try { return unconsentedSchema.parse(parseCanonicalJson(bytes)).workspaces; } catch { return "corrupt"; }
}

/**
 * Note that AMC initialised this folder without a person's consent, so the keys and signed config it just wrote never
 * count as trust. Throws when the note cannot be written: an initialiser that cannot keep the folder untrusted fails.
 */
export function noteFolderInitialisedWithoutConsent(workspace: string, opts: TrustOptions = {}): void {
  const home = homeOf(opts);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  ensureContainedDir(home, "state");
  withControlFileLock({ root: `${home}/state`, name: "folder-trust-unconsented", operation: () => {
    const current = readUnconsented(opts);
    if (current === "corrupt") throw new Error(`the folder trust list at ${home}/${UNCONSENTED_REL} is unreadable; move it aside and run this again`);
    const scope = workspaceScope(workspace);
    if (current.includes(scope)) return;
    writeContained(home, UNCONSENTED_REL, canonicalize({ type: "amc.folder-trust-unconsented", version: 1, workspaces: [...current, scope] }), 0o600);
  } });
}

/** Already initialised by AMC: a key set committed here and a verifying signed `amc.config.yaml` (rule (b)'s test). */
export function folderAlreadyInitialised(workspace: string): boolean {
  try { return keysetAnchoring(workspace).state === "committed" && verifyAmcConfigSignature(workspace).valid; } catch { return false; }
}

/** Why a folder's own files were left out, with the command that trusts it; the tail of every such message. */
const FOLDER_NOT_TRUSTED_REASON = "nobody has trusted this folder on this machine. To trust it, a person runs: amc trust workspace";
/** The one sentence a person reads when a folder's files were not loaded, with the command that trusts it. */
export const FOLDER_NOT_TRUSTED_WORDS = `AMC did not load this folder's instruction files, skills, hooks, project MCP servers or .env file: ${FOLDER_NOT_TRUSTED_REASON}`;

/**
 * HL-24: the folder-trust check AMC's callers hand the credential store, so a project `.env` loads under the same rule as
 * the folder's other files (`admitFolderContent`, so a headless host's AMC_TRUST_WORKSPACE=1 counts on the first run too).
 * Passed in rather than imported there: the credentials module stays small (24 source files).
 */
export function projectEnvAdmitted(projectDir: string): boolean {
  return admitFolderContent(projectDir).loaded;
}

/** HL-24: the words for a project `.env` the credential store found but did not read; null when it skipped none. */
export function skippedProjectEnvWords(store: { readonly paths: { readonly projectEnvFile: string | null }; readonly projectEnvSkipped: ProjectEnvSkip | null }): string | null {
  if (store.projectEnvSkipped === null || store.paths.projectEnvFile === null) return null;
  const why = store.projectEnvSkipped === "not-admitted" ? FOLDER_NOT_TRUSTED_REASON
    : "the program that opened AMC's credential store gave it no folder-trust check, so it reads no project .env";
  return `A .env file exists in this folder (${store.paths.projectEnvFile}) but AMC did not read it: ${why}`;
}
