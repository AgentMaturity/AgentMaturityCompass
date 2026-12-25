import { withDeletionGate } from "../residency/deletionGate.js";
import { verifySignedFileWithAuditor } from "../org/orgSigner.js";
import { removeContained } from "../utils/containedFs.js";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { homedir } from "node:os";
import { z } from "zod";
import { archive, changed, directoryId, fileState, invalid, original, type ChangePlan, type ReviewFile } from "../a4/reviewedChange.js";
import { a4Fail } from "../a4/a4RouterError.js";
import { verifiedStudio } from "../setup/openPrivately.js";
import { readStudioState } from "../studio/studioState.js";
import { requireStudioBridgeBase } from "../studio/studioBridge.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { folderContentVerdict } from "../security/workspaceTrust.js";
import { getSigningPublicKeyPem } from "../crypto/keys.js";
import { leaseRevocationPaths } from "../leases/leaseStore.js";
import { revokeLeaseForCli } from "../leases/leaseCli.js";
import { installHookIntegration, removeHookIntegration, getHookIntegrationStatus } from "./hookIntegration.js";
import { findClaudeCode, measureClaudeCode } from "./hookProviders/claudeCode.js";
import { qualifiedReleases } from "./hookProviders/releaseQualification.js";
import { signedBinding } from "./hookProviders/watchBinding.js";
import { restore, snapshot, withInstallLock, leaseScopes, addManagedIgnoreBlock, hasManagedIgnoreBlock } from "./hookProviders/installFiles.js";

export const watchChange = z.strictObject({
  op: z.enum(["install", "remove", "renew", "mode"]), provider: z.enum(["claude-code", "codex"]),
  programDir: z.string().min(1).max(4096), agentId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/),
  mode: z.enum(["control", "observe"])
});
type Watch = z.infer<typeof watchChange>;
const saved = z.strictObject({ bytes: z.string().nullable(), mode: z.number().int() });
const backup = z.strictObject({ config: saved, ignore: saved, sharedOriginal: saved.optional(), manifest: saved, signature: saved });
type Saved = z.infer<typeof saved>;
function capture(path: string): Saved {
  const before = snapshot(path);
  return { bytes: before.bytes?.toString("base64") ?? null, mode: before.mode };
}
function restoreSaved(path: string, value: Saved): void {
  restore(path, { existed: value.bytes !== null, mode: value.mode, bytes: value.bytes === null ? null : Buffer.from(value.bytes, "base64") });
}

export function hookCommand(root: string, provider: Watch["provider"], mode: Watch["mode"], agent: string, op = "install"): string {
  if (/[\x00-\x1f\x7f]/.test(root) || !watchChange.shape.agentId.safeParse(agent).success) return invalid();
  return "amc connect hooks " + op + " --provider " + provider + (op === "install" ? " --mode " + mode + " --agent " + agent : "")
    + " --workspace '" + root.replaceAll("'", "'\\''") + "'";
}

export async function liveWorkspace(workspace: string): Promise<string> {
  directoryId(workspace);
  if (!existsSync(join(workspace, ".amc"))) throw new Error("Start AMC in its workspace first.");
  const bridge = requireStudioBridgeBase(workspace, undefined);
  if ((await verifiedStudio(workspace))?.base !== bridge) throw new Error("Open AMC directly on this computer and try again.");
  const state = readStudioState(workspace);
  if (!state || typeof process.getuid !== "function" || !Number.isSafeInteger(state.pid) || state.pid <= 0 ||
      (state.pid !== process.pid && execFileSync("/bin/ps", ["-o", "uid=", "-p", String(state.pid)], { encoding:"utf8", timeout:2000 }).trim() !== String(process.getuid())))
    throw new Error("Use a Studio started by this user.");
  return bridge;
}

export async function liveWatch(workspace: string, change: Watch, id: string): Promise<ChangePlan> {
  const bridge = await liveWorkspace(workspace);
  const stamp = () => {
    const state = readStudioState(workspace);
    return canonicalize([state?.pid, state?.startedTs, getSigningPublicKeyPem(workspace, "config-signature")]);
  };
  const identity = stamp();
  const plan = planWatch(workspace, change, bridge, id);
  return { ...plan, identities: [identity, plan.identities], async publish(check) {
    if (await liveWorkspace(workspace) !== bridge || identity !== stamp()) return changed();
    return plan.publish(check);
  } };
}

function unsupported(): never { throw a4Fail(409, "UNSUPPORTED_MODE", "AMC can only watch this program here."); }

// Accept pasted folder names without resolving dot segments or following links.
// directoryId must still see and reject every noncanonical component.
function pastedFolder(value: string): string {
  const quote = value[0];
  const raw = (quote === '"' || quote === "'") && value.endsWith(quote) ? value.slice(1, -1) : value;
  const path = raw.startsWith("~/") ? homedir() + sep + raw.slice(2) : raw;
  if (path.length > 4096) return invalid();
  return path.endsWith(sep) ? path.slice(0, -1) : path;
}

export function planWatch(workspace: string, change: Watch, bridgeBase: string, id: string): ChangePlan {
  const { agentId, mode, provider, op, programDir: input } = watchChange.parse(change);
  const programDir = pastedFolder(input);
  const workspaceId = directoryId(workspace), programId = directoryId(programDir);
  const base = join(workspace, ".amc", "hooks", provider);
  const config = join(programDir, provider === "codex" ? ".codex/hooks.json" : ".claude/settings.local.json");
  const ignore = join(workspace, ".gitignore"), manifest = base + ".json", signature = manifest + ".sig", token = base + ".lease";
  const policy = join(workspace, ".amc", "approval-policy.yaml");
  const roots = () => [directoryId(workspace), directoryId(programDir)];
  const states = () => [fileState(programDir, config), fileState(workspace, ignore), fileState(workspace, manifest),
    fileState(workspace, signature), fileState(workspace, token, true), fileState(workspace, policy), fileState(workspace, policy + ".sig")];
  const identities = states();
  const prior = signedBinding(workspace, provider);
  if ((prior?.programDir ?? (existsSync(manifest) ? workspace : programDir)) !== programDir) return changed();
  const status = getHookIntegrationStatus({ workspace, provider, readonly: true });
  const signed = existsSync(manifest) ? readFileSync(manifest) : null;
  if (signed && !verifySignedFileWithAuditor(workspace, manifest, signed).valid) return changed();
  const installed = signed && z.object({agentId:z.string(),mode:watchChange.shape.mode,provider:watchChange.shape.provider,
    leaseId:z.string().regex(/^lease_[a-f0-9]{32}$/),configSha256:z.string().regex(/^[a-f0-9]{64}$/)}).parse(JSON.parse(signed.toString()));
  if (installed && (installed.provider !== provider || (!status.manifestValid && op !== "remove"))) return changed();
  if ((op === "install") === !!installed || (installed && (installed.agentId !== agentId || (op !== "mode" && installed.mode !== mode)))) return changed();
  if (!installed && [manifest, signature, token].some(path => existsSync(path))) return changed();
  const removing = op === "remove";
  if (mode === "control" && (provider !== "claude-code" || workspace !== programDir)) return unsupported();
  const binary = mode === "control" && !removing && folderContentVerdict(workspace).loaded ? findClaudeCode() : null;
  const claudeCodeInstall = binary ? measureClaudeCode(binary) : null;
  if (mode === "control" && !removing && (!claudeCodeInstall || !qualifiedReleases("claude-code").includes(claudeCodeInstall.version))) return unsupported();
  const previous = { config: capture(config), ignore: capture(ignore), manifest: capture(manifest), signature: capture(signature) };
  const initial = prior ? backup.parse(original(workspace, prior.backupId, prior.backupSha256)) : { ...previous, sharedOriginal: undefined };
  const originalIgnore = initial.sharedOriginal ?? initial.ignore;
  const hash = (file: Saved) => file.bytes === null ? null : sha256Hex(Buffer.from(file.bytes, "base64"));
  // Both installers share one managed block. Preserve its first preimage across either removal order.
  const peer = !installed && op === "install" && hasManagedIgnoreBlock(previous.ignore.bytes ? Buffer.from(previous.ignore.bytes, "base64").toString() : null)
    ? signedBinding(workspace, provider === "codex" ? "claude-code" : "codex") : null;
  const peerBackup = peer && peer.ignoreSha256 === hash(previous.ignore)
    ? backup.parse(original(workspace, peer.backupId, peer.backupSha256)) : null;
  const sharedOriginal = peerBackup?.sharedOriginal ?? peerBackup?.ignore;
  const otherInstalled = () => ["claude-code", "codex", "pi", "gemini-cli", "dsh"].some(name =>
    name !== provider && existsSync(join(workspace, ".amc", "hooks", name + ".json")));
  const keepIgnore = removing && otherInstalled();
  const manifestHash = installed?.configSha256 ?? null;
  if (installed && !prior && !removing)
    throw a4Fail(409,"LEGACY_HOOK","Remove this older hook before installing it with a backup.");
  const drift = installed && (hash(previous.config) !== manifestHash || (prior && hash(previous.ignore) !== prior.ignoreSha256));
  const repair = hookCommand(workspace, provider, mode, agentId, "status");
  const differences = [
    ...(installed && hash(previous.config) !== manifestHash ? [{path:config, expected:manifestHash, actual:hash(previous.config)}] : []),
    ...(prior && hash(previous.ignore) !== prior.ignoreSha256 ? [{path:ignore, expected:prior.ignoreSha256, actual:hash(previous.ignore)}] : [])
  ];
  if (drift && !removing) throw a4Fail(409, "HOOK_DRIFT", "The settings changed. Check them before repairing the hook.", { repair, differences });
  const binding = prior ?? { programDir, workspace, programId, workspaceId, backupId: id, backupSha256: "0".repeat(64), ignoreSha256: "0".repeat(64) };
  const options = { workspace, agentId, mode, provider, bridgeBase, ...(claudeCodeInstall && { claudeCodeInstall }) };
  const files: ReviewFile[] = [];
  function file(path: string, diff: string, beforeSha256: string | null = null, afterSha256: string | null = null, operation = removing ? "remove" : "write") {
    const replacing = operation === "write" && installed && [manifest, signature, token].includes(path);
    files.push({ path, operation: replacing ? "update" : operation, beforeSha256, afterSha256, diff });
  }
  const warnings: string[] = [];
  const expected = { config: "", ignore: "" };
  if (drift) {
    warnings.push("The settings changed. AMC will cancel the pass and keep your files. Check the hooks by hand.", repair);
    for (const row of differences) file(row.path, "Expected " + row.expected + ". Keep the current file.", row.actual, row.actual, "keep");
  } else if (removing) {
    if (!prior) {
      removeHookIntegration({workspace, provider, dryRun: true});
      warnings.push("This older installation has no backup. AMC can remove only its own entries.");
    }
    file(config, "Remove AMC hooks and keep your settings.", hash(previous.config), prior ? hash(initial.config) : null, prior && initial.config.bytes === null ? "remove" : "restore");
    if (!keepIgnore) file(ignore, "Restore the original ignore file.", hash(previous.ignore), prior ? hash(originalIgnore) : null, prior && originalIgnore.bytes === null ? "remove" : "restore");
  } else {
    const result = installHookIntegration({ ...options, dryRun: true, review: { binding, rotate: true, beforeWrite: changed },
      previewFiles(configBytes, ignoreBytes) { expected.config = sha256Hex(configBytes); expected.ignore = sha256Hex(ignoreBytes);
        if (provider === "codex") file(config, configBytes.toString(), hash(previous.config), expected.config);
      } });
    if (provider === "claude-code") file(config, JSON.stringify(result.hooks, null, 2), hash(previous.config), expected.config);
    if (!expected.config) return changed();
    if (expected.ignore !== hash(previous.ignore)) file(ignore, addManagedIgnoreBlock(null), hash(previous.ignore), expected.ignore);
    if (mode === "control" && !existsSync(policy)) {
      file(policy, "Set up the first approval rules.");
      file(policy + ".sig", "Sign the approval rules.");
    }
    if (!prior) binding.ignoreSha256 = expected.ignore;
  }
  if (!removing) file(join(workspace,".amc","studio","leases","issued"), "Record the pass ID, agent, scopes and expiry.", null, null, "create");
  if (!drift) {
    file(manifest, "Bind both folders, handlers, agent, bridge and pass.");
    file(signature, "Signature of this installation.");
    file(token, leaseScopes(mode).join(", ") + " on /hooks for seven days.");
  }
  if (installed) file(leaseRevocationPaths(workspace).file, "Cancel the previous pass.", null, null, "update");
  file(join(workspace, ".amc", "connection-history", id, "original"), "Keep encrypted originals without the pass.", null, null, "create");
  const assertCurrent = () => {
    try {
      if ((removing && keepIgnore !== otherInstalled()) || canonicalize(roots()) !== canonicalize([workspaceId, programId]) || canonicalize(states()) !== canonicalize(identities)) changed();
    } catch { changed(); }
  };
  assertCurrent();
  return { identities: [workspaceId, programId, identities, bridgeBase, claudeCodeInstall],
    display: { ...change, programDir, workspace, bridgeBase, warnings, files, capability: mode, expiresAt: removing ? null : new Date(Date.now() + 604800000).toISOString(),
      command: hookCommand(workspace, provider, mode, agentId, removing ? "remove" : "install") },
    async publish(check) {
      check();
      assertCurrent();
      const backupSha256 = archive(workspace, id, { ...previous, sharedOriginal });
      check();
      assertCurrent();
      if (removing) {
        if (!installed) return changed();
        if (!prior && !drift) removeHookIntegration({ workspace, provider });
        else withInstallLock(workspace, base + ".lock", () => {
          assertCurrent();
          check();
          revokeLeaseForCli({ workspace, leaseId: installed.leaseId, reason: "Owner stopped watching" });
          if (drift) return;
          assertCurrent();
          check();
          withDeletionGate({workspace,executor:"remove-reviewed-hook",target:{kind:"caches"}}, () => {
          assertCurrent();
          check();
          restoreSaved(config, initial.config);
          if (!keepIgnore) restoreSaved(ignore, originalIgnore);
          for (const suffix of [".lease",".json.sig",".json"]) removeContained(workspace, ".amc/hooks/" + provider + suffix);
          });
        });
        return { provider, agentId, mode, expiresAt: null, installed: false, manualRepair: !!drift };
      }
      if (claudeCodeInstall && (sha256Hex(readFileSync(claudeCodeInstall.binaryPath)) !== claudeCodeInstall.sha256 || !folderContentVerdict(workspace).loaded)) return changed();
      const result = installHookIntegration({ ...options, review: { binding: prior ?? { ...binding, backupSha256 }, rotate: true,
        beforeMember(path) {
          check();
          if (canonicalize(roots()) !== canonicalize([workspaceId,programId])) changed();
          const index = [config,ignore,manifest,signature,token].indexOf(path);
          if (index < 0) return changed();
          const actual = fileState(path === config ? programDir : workspace,path,path === token);
          if (actual !== identities[index] && !(index > 1 && !installed && actual.endsWith(",null]") && identities[index]!.endsWith(",null]"))) changed();
        },
        beforeWrite(configBytes, ignoreBytes) {
          check();
          if (!existsSync(base + ".lock") || sha256Hex(configBytes) !== expected.config || sha256Hex(ignoreBytes) !== expected.ignore) changed();
          const now = states();
          if (now[0] !== identities[0] || now[1] !== identities[1] || canonicalize(roots()) !== canonicalize([workspaceId,programId])) changed();
          for (let i = 2; i < now.length; i++) {
            // Taking the install lock can create the hooks directory, never any file.
            if (now[i] !== identities[i] && (installed || !now[i]!.endsWith(",null]") || !identities[i]!.endsWith(",null]"))) changed();
          }
        } } });
      return { provider, agentId, mode, expiresAt: new Date(result.lease.expiresTs!).toISOString(), installed: true };
    } };
}
