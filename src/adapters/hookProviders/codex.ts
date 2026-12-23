import { hookPublication, watchBinding, boundConfig, checkBinding, verifyInstalledFile } from "./watchBinding.js";
/**
 * `amc connect hooks install|status|remove --provider codex` (P2-17), observe mode only.
 *
 * Codex 0.165.0's PreToolUse fails open (docs/source-reviews/P2-17-codex-hooks.md), so AMC installs no control hook.
 * The installer writes `.codex/hooks.json` with a PostToolUse command hook, and one for each session hook Codex documents
 * (sessionObservations.ts SESSION_EVENTS, recorded leniently as Codex's own word), all running AMC's forwarder
 * (codexObserveForwarder.ts), plus the signed manifest, the dedicated observe lease and the .gitignore block the
 * other providers use. It refuses to touch a `.codex/hooks.json` it did not write. Codex runs a project hook only after
 * the user trusts it (its trusted hash), so nothing is observed until then. Claim: "observed" only.
 */
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { revokeLeaseForCli } from "../../leases/leaseCli.js";
import { signFileWithAuditor } from "../../org/orgSigner.js";
import { writeFileAtomic } from "../../utils/fs.js";
import { sha256Hex } from "../../utils/hash.js";
import type { HookIntegrationStatus, HookMutationResult, InstallHookIntegrationOptions, RemoveHookIntegrationOptions } from "../hookIntegration.js";
import { verifyManagedLease } from "../managedHookLease.js";
import { codexLostObservationsPath } from "../codex/codexObserveForwarder.js";
import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import { stableNodePath } from "./nodePath.js";
import { SESSION_EVENTS } from "../../bridge/sessionObservations.js";
import {
  addManagedIgnoreBlock, assertAllPathsSafe, fileChange, HOOK_INTEGRATION_ID, HOOK_TOKEN_MODE, HookIntegrationError, hasManagedIgnoreBlock,
  ignoreBlockHash, leaseManifestFields, loadSignedHookManifest, managedLeaseStatus, obtainHookLease, parseInstallOptions, relativePortable, removeDirIfEmpty, removeInstallationFiles, snapshot, withInstallLock,
  type HookFileChange,
} from "./installFiles.js";

/** Codex 0.165.0 (tag rust-v0.165.0, commit 360319d8), whose hooks contract AMC reviewed. */
/**
 * What a person must do in Codex before anything is observed. Measured against codex-cli 0.167.0 signed in with
 * ChatGPT (2026-11-13): `codex exec` did not load a project `.codex/hooks.json` until the folder and the hook were
 * trusted in Codex; once Codex ran the hook, AMC recorded the call.
 */
export const CODEX_NEXT_STEPS: readonly string[] = Object.freeze([
  "sign in to Codex if you have not: codex login (AMC never sees or stores the sign-in)",
  "start codex in this folder and trust the folder when Codex asks",
  "in Codex, run /hooks and trust the hooks labelled \"AMC records this tool call\" and \"AMC records this session event\"",
  "run a task in Codex; each tool call it reports is then recorded by AMC as observed"
]);

export const CODEX_HOOK_SOURCE = {
  provider: "codex",
  contract: "Codex lifecycle hooks: PostToolUse command handler (observe only; PreToolUse fails open)",
  url: "https://github.com/openai/codex/blob/360319d8dee62d87e2d59fc0c21805d79519cfed/codex-rs/hooks/schema/generated/post-tool-use.command.input.schema.json",
  reference: "360319d8dee62d87e2d59fc0c21805d79519cfed",
} as const;

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const legacyCodexManifest = z.strictObject({
  v: z.literal(1),
  installationId: z.literal(HOOK_INTEGRATION_ID),
  provider: z.literal("codex"),
  mode: z.literal("observe"),
  source: z.strictObject({ provider: z.literal("codex"), contract: z.string(), url: z.string().url(), reference: z.string() }),
  configPath: z.literal(".codex/hooks.json"),
  configSha256: sha256Schema,
  forwarderPath: z.string().min(1),
  createdDirs: z.array(z.literal(".codex")),
  ignorePath: z.literal(".gitignore"),
  ignoreBlockSha256: sha256Schema,
  tokenPath: z.literal(".amc/hooks/codex.lease"),
  ...leaseManifestFields,
  installedTs: z.number().int(),
  updatedTs: z.number().int(),
});
const codexManifestSchema = z.discriminatedUnion("v", [legacyCodexManifest, legacyCodexManifest.extend({ v: z.literal(2), binding: watchBinding })]);
type CodexManifest = z.infer<typeof codexManifestSchema>;

function codexPaths(workspace: string) {
  const base = join(workspace, ".amc", "hooks", "codex");
  return { config: boundConfig(workspace, "codex", ".codex/hooks.json"), ignore: join(workspace, ".gitignore"), token: `${base}.lease`, manifest: `${base}.json`,
    signature: `${base}.json.sig`, lock: `${base}.lock` };
}

/** Whether `.codex/hooks.json` names every session hook AMC installs (an install made before AMC observed sessions does not). */
function sessionHooksInstalled(configPath: string): boolean {
  try {
    const hooks = (JSON.parse(readFileSync(configPath, "utf8")) as { hooks?: Record<string, unknown> }).hooks ?? {};
    return SESSION_EVENTS.codex.every((event) => Object.hasOwn(hooks, event));
  } catch {
    return false;
  }
}

const LIMITATIONS = [
  "observation only: Codex's PreToolUse lets a call run when its hook fails, so AMC controls no Codex call",
  "Codex runs this project hook only after you trust it in Codex; nothing is observed until then",
  "AMC records what Codex reports at PostToolUse (digests of input and output, never their contents); calls Codex does not report are not covered",
  "AMC records Codex's session hooks (start and end, prompts as digests, turn ends, sub-agents, compaction, interrupts) as Codex's own report; a payload AMC cannot read is recorded as unreadable",
];

/** One shell word for `$SHELL -lc`: single-quoted; a path holding a single quote or a control character is refused. */
function shellWord(value: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new HookIntegrationError("HOOK_PATH_UNSAFE", `path cannot be quoted for Codex's shell: ${value}`);
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * `.codex/hooks.json` (Codex HooksFile): a PostToolUse command hook for every tool and one per session hook, running AMC's
 * forwarder. SessionEnd and Interrupt allow Codex at most 3 seconds (https://learn.chatgpt.com/docs/hooks, read 2026-11-16).
 */
function hooksFile(workspace: string, forwarderPath: string): Buffer {
  const command = [stableNodePath(), forwarderPath, workspace].map(shellWord).join(" ");
  const session = Object.fromEntries(SESSION_EVENTS.codex.map((event) => [event, [{ hooks: [{ type: "command", command,
    timeout: event === "SessionEnd" || event === "Interrupt" ? 3 : 10, statusMessage: "AMC records this session event" }] }]]));
  const file = { description: "AMC managed observation hook; written by `amc connect hooks install --provider codex`. Do not edit.",
    hooks: { PostToolUse: [{ hooks: [{ type: "command", command, timeout: 10, statusMessage: "AMC records this tool call" }] }], ...session } };
  return Buffer.from(`${JSON.stringify(file, null, 2)}\n`, "utf8");
}

const loadManifest = (workspace: string, paths: ReturnType<typeof codexPaths>): CodexManifest | null => loadSignedHookManifest(workspace, paths, codexManifestSchema, "Codex");

const fileSha = (path: string): string | null => (existsSync(path) ? sha256Hex(readFileSync(path)) : null);

/** What the hook noted it could not hand to AMC (codexObserveForwarder.ts): a count, and the latest time and reason. */
export function codexForwardConfig(workspace: string) {
  const paths = codexPaths(workspace);
  assertAllPathsSafe(workspace, [paths.token, paths.manifest, paths.signature, paths.ignore]);
  const manifest = loadManifest(workspace, paths);
  if (!manifest) throw new Error("Check the signed Codex installation.");
  if (manifest.v === 2) {
    checkBinding(workspace, manifest.binding, true);
    if (paths.config !== join(manifest.binding.programDir, manifest.configPath)) throw new Error("Check the program folder.");
    verifyInstalledFile(paths.config, manifest.configSha256);
    if (!hasManagedIgnoreBlock(readFileSync(paths.ignore,"utf8"))) throw new Error("Protect hook files first.");
  }
  const token = readFileSync(paths.token, "utf8").trim();
  if (!token || (statSync(paths.token).mode & 0o777) !== 0o600) throw new Error("Check the Codex pass.");
  if (manifest.v === 2) {
    const lease = verifyManagedLease({workspace, tokenPath:paths.token, expectedAgentId:manifest.agentId, mode:"observe"});
    if (!lease.valid || lease.payload?.leaseId !== manifest.leaseId || token !== readFileSync(paths.token,"utf8").trim())
      throw new Error("AMC refused the Codex pass.");
  }
  return {workspace, agentId:manifest.agentId, bridgeBase:manifest.bridgeBase, token, receiptPublicKeys:[]};
}

function lostObservations(workspace: string): HookIntegrationStatus["lostObservations"] {
  let lines: string[];
  try { lines = readFileSync(codexLostObservationsPath(workspace), "utf8").split("\n").filter((line) => line.trim().length > 0); }
  catch { return undefined; }
  if (lines.length === 0) return undefined;
  let last: { ts?: unknown; reason?: unknown } = {};
  try { last = JSON.parse(lines.at(-1)!) as typeof last; } catch { /* a torn last line still counts */ }
  return { count: lines.length, lastTs: typeof last.ts === "number" ? last.ts : 0,
    // The file sits in the workspace, where the agent can write: its reason is shown escaped, on one line, bounded.
    lastReason: typeof last.reason === "string" ? escapeTerminalControls(last.reason.replace(/\s+/g, " ").slice(0, 300)) : "unknown" };
}

function result(operation: "install" | "remove", dryRun: boolean, applied: boolean, files: HookFileChange[],
  lease: { leaseId: string | null; expiresTs: number | null }): HookMutationResult {
  return { operation, provider: "codex", mode: "observe", source: CODEX_HOOK_SOURCE, dryRun, applied, changed: files.some((file) => file.action !== "unchanged"),
    files, lease: { scope: "hook:observe", scopes: ["hook:observe"], route: "/hooks", ...lease }, limitations: LIMITATIONS };
}

/** Install the Codex observation hook for the AMC CLI at `cliPath`, running its built forwarder (dist/adapters/codex). */
export function installCodexHook(options: InstallHookIntegrationOptions, cliPath: string): HookMutationResult {
  const { mode, workspace, agentId, bridgeBase, ttl, rpm } = parseInstallOptions(options);
  if (mode !== "observe") throw new HookIntegrationError("HOOK_PROVIDER_UNSUPPORTED", "Codex supports observe mode only: its PreToolUse hook fails open");
  const forwarderPath = join(dirname(cliPath), "adapters", "codex", "codexObserveForwarder.js");
  if (!existsSync(forwarderPath)) throw new HookIntegrationError("HOOK_PATH_UNSAFE", `AMC's Codex forwarder is missing: ${forwarderPath}; build or reinstall AMC`);
  const paths = codexPaths(workspace);
  if (options.review) {
    checkBinding(workspace, options.review.binding);
    paths.config = join(options.review.binding.programDir, ".codex", "hooks.json");
    assertAllPathsSafe(options.review.binding.programDir, [paths.config]);
  }
  assertAllPathsSafe(workspace, Object.values(paths).filter(path => path !== paths.config));

  const execute = (): HookMutationResult => {
    const existing = loadManifest(workspace, paths);
    if (existing?.v === 2 && existing.binding.programDir !== options.review?.binding.programDir) throw new Error("Use Connections to change this installation.");
    const configBytes = hooksFile(workspace, forwarderPath);
    const currentSha = fileSha(paths.config);
    if (currentSha !== null && currentSha !== existing?.configSha256) {
      throw new HookIntegrationError("HOOK_OWNERSHIP_CONFLICT", ".codex/hooks.json exists but is not the file AMC's signed manifest installed; AMC does not merge Codex hooks");
    }
    const ignoreBefore = snapshot(paths.ignore);
    const ignoreBytes = Buffer.from(addManagedIgnoreBlock(ignoreBefore.bytes?.toString("utf8") ?? null), "utf8");
    const before = { config: snapshot(paths.config), ignore: ignoreBefore, token: snapshot(paths.token), manifest: snapshot(paths.manifest),
      signature: snapshot(paths.signature) };
    options.previewFiles?.(configBytes, ignoreBytes);
    if (options.dryRun) {
      return result("install", true, false, [
        fileChange(paths.config, false, before.config, configBytes, true), fileChange(paths.ignore, false, ignoreBefore, ignoreBytes, true),
        fileChange(paths.token, true, before.token, Buffer.from("planned dedicated lease\n"), true),
        fileChange(paths.manifest, false, before.manifest, Buffer.from("planned signed manifest\n"), true),
      ], { leaseId: null, expiresTs: null });
    }
    options.review?.beforeWrite(configBytes, ignoreBytes);
    const existingLease = verifyManagedLease({ workspace, tokenPath: paths.token, expectedAgentId: agentId, mode });
    const { token, payload: lease, issued } = obtainHookLease({ workspace, agentId, mode, ttl, rpm, tokenPath: paths.token, existing: options.review?.rotate ? { ...existingLease, valid: false } : existingLease });
    const now = Date.now();
    const manifest = codexManifestSchema.parse({
      ...(options.review ? { v: 2, binding: options.review.binding } : { v: 1 }), installationId: HOOK_INTEGRATION_ID, provider: "codex", mode, source: CODEX_HOOK_SOURCE, configPath: ".codex/hooks.json",
      configSha256: sha256Hex(configBytes), forwarderPath, createdDirs: existing?.createdDirs ?? (existsSync(dirname(paths.config)) ? [] : [".codex"]),
      ignorePath: ".gitignore", ignoreBlockSha256: ignoreBlockHash(), tokenPath: relativePortable(workspace, paths.token), agentId, bridgeBase,
      leaseId: lease.leaseId, leaseIssuedTs: lease.issuedTs, leaseExpiresTs: lease.expiresTs, installedTs: existing?.installedTs ?? now, updatedTs: now,
    });
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const publication = hookPublication(options.review);
    try {
      publication.write(paths.ignore, () => writeFileAtomic(paths.ignore, ignoreBytes, ignoreBefore.existed ? ignoreBefore.mode : 0o644));
      publication.write(paths.token, () => writeFileAtomic(paths.token, `${token}\n`, HOOK_TOKEN_MODE));
      publication.write(paths.config, () => {
        mkdirSync(dirname(paths.config), { recursive: true });
        writeFileAtomic(paths.config, configBytes, 0o644);
      });
      publication.write(paths.manifest, () => writeFileAtomic(paths.manifest, manifestBytes, 0o644));
      publication.write(paths.signature, () => { signFileWithAuditor(workspace, paths.manifest, manifestBytes); });
      if (issued && existing && existing.leaseId !== lease.leaseId) revokeLeaseForCli({ workspace, leaseId: existing.leaseId, reason: "AMC Codex hook lease rotated" });
    } catch (error) {
      for (const key of ["config", "ignore", "token", "manifest", "signature"] as const) publication.undo(paths[key], before[key]);
      if (issued) {
        try { revokeLeaseForCli({ workspace, leaseId: lease.leaseId, reason: "AMC Codex hook installation rolled back" }); } catch { /* keep the original error */ }
      }
      throw error;
    }
    return result("install", false, true, [
      fileChange(paths.config, false, before.config, configBytes, false), fileChange(paths.ignore, false, ignoreBefore, ignoreBytes, false),
      fileChange(paths.token, true, before.token, Buffer.from(`${token}\n`), false), fileChange(paths.manifest, false, before.manifest, manifestBytes, false),
      { path: paths.signature, action: before.signature.existed ? "update" : "create", sensitive: false },
    ], { leaseId: lease.leaseId, expiresTs: lease.expiresTs });
  };
  return options.dryRun ? execute() : withInstallLock(workspace, paths.lock, execute);
}

export function codexHookStatus(workspaceInput: string): HookIntegrationStatus {
  const workspace = resolve(workspaceInput);
  const paths = codexPaths(workspace);
  assertAllPathsSafe(workspace, Object.values(paths).filter(path => path !== paths.config));
  const files = { config: paths.config, ignore: paths.ignore, token: paths.token, manifest: paths.manifest, signature: paths.signature };
  const base = { provider: "codex" as const, source: CODEX_HOOK_SOURCE, files };
  if (![paths.config, paths.token, paths.manifest, paths.signature].some((path) => existsSync(path))) {
    return { ...base, agentId: null, mode: null, state: "not-installed", configOwned: false, manifestValid: false, leaseValid: false, leaseId: null, expiresTs: null, issues: [] };
  }
  const issues: string[] = [];
  let manifest: CodexManifest | null = null;
  try {
    manifest = loadManifest(workspace, paths);
    if (manifest?.v === 2) checkBinding(workspace, manifest.binding);
  } catch (error) {
    manifest = null;
    issues.push(error instanceof Error ? error.message : String(error));
  }
  const configOwned = manifest !== null && fileSha(paths.config) === manifest.configSha256;
  if (manifest && !configOwned) issues.push(".codex/hooks.json is missing or changed after installation");
  if (configOwned && !sessionHooksInstalled(paths.config)) {
    issues.push("installed without the session hooks (session start and end, prompts, sub-agents, compaction); "
      + "run `amc connect hooks install --provider codex` again to observe whole sessions");
  }
  const forwarderMissing = manifest !== null && !existsSync(manifest.forwarderPath);
  if (forwarderMissing) issues.push("AMC's Codex forwarder is missing; build or reinstall AMC");
  const ignoreProtected = hasManagedIgnoreBlock(existsSync(paths.ignore) ? readFileSync(paths.ignore, "utf8") : null);
  if (manifest && !ignoreProtected) issues.push(".amc/hooks/ is not protected by .gitignore");
  const lease = managedLeaseStatus(workspace, paths.token, manifest, issues);
  const matches = manifest !== null && lease.payload?.leaseId === manifest.leaseId;
  const state: HookIntegrationStatus["state"] = !matches || (!lease.valid && !lease.expired) || !ignoreProtected ? "invalid"
    : lease.expired ? "expired" : !configOwned || forwarderMissing ? "drifted" : "installed";
  const lost = lostObservations(workspace);
  if (lost) {
    issues.push(`${lost.count} Codex tool call report${lost.count === 1 ? " was" : "s were"} not recorded by AMC`
      + `${lost.lastTs > 0 ? ` (latest ${new Date(lost.lastTs).toISOString()}: ${lost.lastReason})` : ""}. `
      + "Those calls ran in Codex but are missing from AMC's records. Check that AMC Studio is running (amc up) and that AMC is up to date.");
  }
  return { ...base, agentId: manifest?.agentId ?? null, mode: manifest ? "observe" : null, state, configOwned, manifestValid: manifest !== null,
    leaseValid: matches && lease.valid, leaseId: manifest?.leaseId ?? null, expiresTs: manifest?.leaseExpiresTs ?? null, issues,
    ...(lost ? { lostObservations: lost } : {}) };
}

/** Revoke the lease, then remove AMC's own files through the deletion gate; a changed `.codex/hooks.json` is left in place. */
export function removeCodexHook(options: RemoveHookIntegrationOptions): HookMutationResult {
  const workspace = resolve(options.workspace);
  const paths = codexPaths(workspace);
  assertAllPathsSafe(workspace, Object.values(paths).filter(path => path !== paths.config));
  const dryRun = options.dryRun === true;
  const execute = (): HookMutationResult => {
    const manifest = loadManifest(workspace, paths);
    if (manifest?.v === 2) throw new Error("Use Connections or --workspace to remove this installation.");
    if (!manifest) return result("remove", dryRun, false, [], { leaseId: null, expiresTs: null });
    if (existsSync(paths.config) && fileSha(paths.config) !== manifest.configSha256) {
      throw new HookIntegrationError("HOOK_OWNERSHIP_CONFLICT", ".codex/hooks.json differs from the signed installation manifest");
    }
    // The hook's own note of lost reports goes with the installation; it is AMC's file under .amc/hooks/.
    const lostNote = codexLostObservationsPath(workspace);
    assertAllPathsSafe(workspace, [lostNote]);
    const targets = [paths.config, paths.token, paths.manifest, paths.signature, ...(existsSync(lostNote) ? [lostNote] : [])];
    const files = targets.map((path) => fileChange(path, path === paths.token, snapshot(path), null, dryRun));
    const lease = { leaseId: manifest.leaseId, expiresTs: manifest.leaseExpiresTs };
    if (dryRun) return result("remove", true, false, files, lease);
    revokeLeaseForCli({ workspace, leaseId: manifest.leaseId, reason: "AMC Codex hook integration removed" });
    removeInstallationFiles(workspace, "hook-codex-remove", targets);
    // Only the folder this installation created (the signed manifest says so), and only when nothing else is in it.
    if (manifest.createdDirs.includes(".codex")) removeDirIfEmpty(dirname(paths.config));
    return result("remove", false, true, files, lease);
  };
  return dryRun ? execute() : withInstallLock(workspace, paths.lock, execute);
}
