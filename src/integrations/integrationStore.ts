import { isConnectorSecretRef } from "./integrationSchema.js";
import { reservedConnectionKey } from "./reservedConnectionKey.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { readContained } from "../utils/containedFs.js";
import YAML from "yaml";
import { getSigningKey, signHexDigest } from "../crypto/keys.js";
import { capturePublicConfigAuthority, captureRawConfigPair, captureRawConfigPairForAsync, verifyRawConfigSignature } from "../config/configSignaturePair.js";
import { AntiRollbackError, highWaterPath, readHighWater, recordHighWater, workspaceScope, type HighWaterEntry } from "../keys/highWater.js";
import { assertOwnerMode } from "../mode/mode.js";
import { captureOrgFiles, captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { orgSignatureSchema } from "../org/orgSchema.js";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { assertStartingFile } from "../utils/startingFile.js";
import { isWithin, physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { ensureVaultUnlocked } from "../vault/openVault.js";
import { getVaultSecret, setVaultSecret, vaultStatus } from "../vault/vault.js";
import { integrationsConfigSchema, type IntegrationsConfig } from "./integrationSchema.js";

const integrationsSignatureSchema = orgSignatureSchema.omit({ envelope: true });

const connectorGenerationKey = (workspace: string): string => `integrations-config:${workspaceScope(workspace)}`;

function requireMachineConnectorState(workspace: string): void {
  const state = highWaterPath();
  if (isWithin(workspace, state) || isWithin(physicalPathWithMissingSuffix(workspace), physicalPathWithMissingSuffix(state))) {
    throw new Error("Set AMC_HOME outside the workspace before signing connector configuration.");
  }
}

/** Verification and the high-water check apply only to vendor connectors. */
export function assertConnectorConfigGeneration(workspace: string, generation: number | undefined, digest: string): void {
  if (generation === undefined) throw new Error("DELIVERY_CONFIGURATION_GENERATION_REQUIRED");
  try {
    requireMachineConnectorState(workspace);
    if (!recordHighWater(connectorGenerationKey(workspace), generation, digest)) {
      throw new Error("Connector generation could not be recorded.");
    }
  } catch (error) {
    throw new Error(error instanceof AntiRollbackError ? "DELIVERY_CONFIGURATION_ROLLBACK" : "DELIVERY_CONFIGURATION_STATE_UNAVAILABLE");
  }
}

function numbered(body: Buffer, sequence: number): string {
  const document = YAML.parseDocument(body.toString("utf8"));
  document.setIn(["integrations", "connectorGeneration"], sequence);
  return document.toString();
}

/** In a workspace that has had a connector, AMC's own text also carries the number of the last signed version. */
function assertIntegrationsStart(workspace: string, path: string, body: Buffer): void {
  const last = readHighWater(connectorGenerationKey(workspace))?.sequence;
  assertStartingFile(workspace, path, body, "amc integrations sign", last === undefined ? [] : [numbered(body, last)]);
}

function stageConnectorGeneration(workspace: string, body: Buffer, config: IntegrationsConfig) {
  const key = connectorGenerationKey(workspace);
  const settings = config.integrations;
  let expected: Pick<HighWaterEntry, "sequence" | "sha256"> | null = readHighWater(key);
  if (expected === null && settings.connectorGeneration === undefined
    && !settings.channels.some(channel => channel.type !== "webhook" && channel.type !== "slack_webhook")) return undefined;
  requireMachineConnectorState(workspace);
  const sequence = (expected?.sequence ?? 0) + 1;
  if (!Number.isSafeInteger(sequence)) throw new Error("The connector configuration generation is exhausted.");
  const bytes = Buffer.from(numbered(body, sequence)), digest = sha256Hex(bytes);
  const assertCurrent = () => {
    requireMachineConnectorState(workspace);
    const current = readHighWater(key);
    if (current?.sequence !== expected?.sequence || current?.sha256 !== expected?.sha256) {
      throw new Error("Connector configuration generation changed while signing. Try again.");
    }
  };
  return { bytes, assertCurrent, record(path: string) {
    if (path !== integrationsConfigPath(workspace)) return;
    assertCurrent(); // The pair publisher holds its shared lock and has yet to publish the new signature.
    if (!recordHighWater(key, sequence, digest)) throw new Error("AMC home is not writable. The connector configuration was not signed.");
    expected = { sequence, sha256: digest };
  } };
}

export function integrationsConfigPath(workspace: string): string {
  return join(workspace, ".amc", "integrations.yaml");
}

export function integrationsConfigSigPath(workspace: string): string {
  return `${integrationsConfigPath(workspace)}.sig`;
}

function defaultIntegrationsConfig(): IntegrationsConfig {
  return integrationsConfigSchema.parse({
    integrations: {
      version: 1,
      channels: [
        {
          id: "ops-webhook",
          type: "webhook",
          url: "http://127.0.0.1:9999/amc",
          secretRef: "vault:integrations/ops-webhook",
          enabled: true
        },
        {
          id: "ops-slack",
          type: "slack_webhook",
          webhookUrlRef: "vault:integrations/ops-slack-webhook",
          channel: "#amc-alerts",
          enabled: false
        }
      ],
      defaults: {
        delivery: {
          ordered: true,
          recordDeadLetters: true,
          maxRounds: 3,
          retry: {
            maxAttempts: 5,
            initialBackoffMs: 250,
            maxBackoffMs: 10_000,
            jitterFactor: 0.2,
            timeoutMs: 10_000
          }
        }
      },
      routing: {
        APPROVAL_REQUEST_CREATED: ["ops-webhook"],
        APPROVAL_DECISION_RECORDED: ["ops-webhook"],
        APPROVAL_QUORUM_MET: ["ops-webhook"],
        APPROVAL_DENIED: ["ops-webhook"],
        APPROVAL_CANCELLED: ["ops-webhook"],
        APPROVAL_EXPIRED: ["ops-webhook"],
        APPROVAL_CONSUMED: ["ops-webhook"],
        INCIDENT_CREATED: ["ops-webhook", "ops-slack"],
        FREEZE_APPLIED: ["ops-webhook"],
        DRIFT_REGRESSION_DETECTED: ["ops-webhook", "ops-slack"],
        BUDGET_EXCEEDED: ["ops-webhook", "ops-slack"],
        CI_GATE_FAILED: ["ops-webhook"],
        CI_GATE_PASSED: ["ops-webhook"],
        VALUE_REGRESSION_DETECTED: ["ops-webhook"],
        EXPERIMENT_FAILED: ["ops-webhook"],
        EXPERIMENT_PASSED: ["ops-webhook"],
        PLUGIN_INSTALL_REQUESTED: ["ops-webhook"],
        PLUGIN_INSTALLED: ["ops-webhook"],
        PLUGIN_UPGRADED: ["ops-webhook"],
        PLUGIN_REMOVED: ["ops-webhook"],
        PLUGIN_INTEGRITY_BROKEN: ["ops-webhook"],
        BENCH_PUBLISHED: ["ops-webhook"],
        BENCH_IMPORT_FAILED: ["ops-webhook"]
      }
    }
  });
}

export function resolveSecretRef(workspace: string, secretRef: string, connectorId?: string): string | null {
  if ((connectorId ? !isConnectorSecretRef(connectorId, secretRef) : reservedConnectionKey(secretRef.slice(6))) || !secretRef.startsWith("vault:")) {
    return null;
  }
  ensureVaultUnlocked(workspace);
  const key = secretRef.slice("vault:".length);
  return getVaultSecret(workspace, key);
}

function signConfig(workspace: string, filePath: string): string {
  const digest = sha256Hex(readFileSync(filePath));
  const sig = {
    digestSha256: digest,
    signature: signHexDigest(digest, getSigningKey(workspace, "config-signature")),
    signedTs: Date.now(),
    signer: "auditor" as const
  };
  const sigPath = `${filePath}.sig`;
  writeFileAtomic(sigPath, JSON.stringify(sig, null, 2), 0o644);
  return sigPath;
}

export function initIntegrationsConfig(workspace: string): {
  path: string;
  sigPath: string;
} {
  const path = integrationsConfigPath(workspace);
  const config = defaultIntegrationsConfig();
  const body = Buffer.from(YAML.stringify(config));
  assertIntegrationsStart(workspace, path, body);
  ensureDir(join(workspace, ".amc"));
  ensureVaultUnlocked(workspace);
  if (!getVaultSecret(workspace, "integrations/ops-webhook")) {
    setVaultSecret(workspace, "integrations/ops-webhook", randomUUID().replace(/-/g, ""));
  }
  const generation = stageConnectorGeneration(workspace, body, config);
  if (generation !== undefined) {
    return captureRawConfigPair(workspace, path, generation.bytes, { beforePublish: generation.assertCurrent })
      .prepareSync().publish(generation.record);
  }
  writeFileAtomic(path, body, 0o644);
  const sigPath = signConfig(workspace, path);
  return {
    path,
    sigPath
  };
}

/** Secret persistence can precede a later signer refusal; do not report it as rollback or zero effects. */
class IntegrationsInitializationError extends Error {
  readonly code = "INTEGRATIONS_INITIALIZATION_INCOMPLETE";
  constructor(readonly secretWriteAttempted: boolean, readonly secretWriteReturned: boolean, cause: unknown) {
    super("integration initialization did not complete; inspect secret persistence and nested config publication before retrying", { cause });
    this.name = "IntegrationsInitializationError";
  }
}
/** Actual raw config-purpose successor; secret setup stays synchronous and no body precedes checked Sign. */
export async function initIntegrationsConfigAsync(workspace: string, beforePublish?: () => void): Promise<{ path: string; sigPath: string }> {
  const publicCurrent = capturePublicConfigAuthority(workspace);
  const caller = beforePublish, maySign = () => {
    publicCurrent();
    caller?.();
    if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode does not authorize integration config signing");
    publicCurrent();
  };
  maySign();
  const path = integrationsConfigPath(workspace), previous = captureOrgPairs([path]);
  const config = defaultIntegrationsConfig(), body = Buffer.from(YAML.stringify(config)), secretKey = "integrations/ops-webhook";
  assertIntegrationsStart(workspace, path, body);
  const generation = stageConnectorGeneration(workspace, body, config);
  let secretWriteAttempted = false, secretWriteReturned = false;
  try {
    publicCurrent();
    ensureDir(join(workspace, ".amc")); ensureVaultUnlocked(workspace);
    publicCurrent();
    let selectedSecret = getVaultSecret(workspace, secretKey);
    if (!selectedSecret) {
      selectedSecret = randomUUID().replace(/-/g, "");
      publicCurrent();
      secretWriteAttempted = true;
      setVaultSecret(workspace, secretKey, selectedSecret); secretWriteReturned = true;
      publicCurrent();
    }
    const originalSecret = selectedSecret;
    const assertInputsCurrent = () => {
      maySign();
      generation?.assertCurrent();
      if (!vaultStatus(workspace).unlocked || getVaultSecret(workspace, secretKey) !== originalSecret)
        throw new Error("integration secret authority changed while config signing was prepared");
      publicCurrent();
    };
    const pair = captureRawConfigPairForAsync(workspace, path, generation?.bytes ?? body, { previous, beforePublish: assertInputsCurrent });
    const prepared = await pair.prepare();
    const result = prepared.publish(generation?.record); prepared.assertCurrent();
    return result;
  } catch (cause) {
    if (!secretWriteAttempted) throw cause;
    throw new IntegrationsInitializationError(secretWriteAttempted, secretWriteReturned, cause);
  }
}

async function publishIntegrationsConfigPair(pair: ReturnType<typeof captureRawConfigPairForAsync>, generation: ReturnType<typeof stageConnectorGeneration>) {
  const prepared = await pair.prepare();
  const result = prepared.publish(generation?.record);
  prepared.assertCurrent();
  return { ...result, digest: pair.digestSha256 };
}

/**
 * Signs the operator-edited integrations.yaml (owner mode), so a channel's url, its enabled flag and the routing can
 * change after `init`. The captured bytes are strict-parsed and those same bytes are signed; an invalid config is
 * never signed. Secrets stay vault references: a missing one fails at delivery, never here.
 */
export async function signIntegrationsConfigAsync(workspace: string): Promise<{ path: string; sigPath: string; digest: string }> {
  assertOwnerMode(workspace, "integrations sign");
  const path = integrationsConfigPath(workspace);
  const previous = captureOrgFiles([path, integrationsConfigSigPath(workspace)], workspace), body = orgPairBytes(previous, path);
  if (body === null) throw new Error("integrations config missing: run `amc integrations init` first");
  const config = integrationsConfigSchema.parse(YAML.parse(body.toString("utf8")) as unknown);
  const generation = stageConnectorGeneration(workspace, body, config);
  const pair = captureRawConfigPairForAsync(workspace, path, generation?.bytes, { previous, beforePublish: generation?.assertCurrent });
  return publishIntegrationsConfigPair(pair, generation);
}

function readIntegrationsSnapshot(workspace: string) {
  const path = integrationsConfigPath(workspace), sigPath = integrationsConfigSigPath(workspace);
  const previous = captureOrgFiles([path, sigPath], workspace);
  const body = orgPairBytes(previous, path), sidecar = orgPairBytes(previous, sigPath);
  if (body === null || sidecar === null) throw new Error("Signed integrations configuration is missing. Run `amc integrations init` first.");
  const digest = sha256Hex(body);
  let parsedSignature: unknown;
  try { parsedSignature = JSON.parse(sidecar.toString("utf8")); }
  catch { throw new Error("The integrations configuration signature could not be read."); }
  const signature = integrationsSignatureSchema.safeParse(parsedSignature);
  if (!signature.success || digest !== signature.data.digestSha256 || !verifyRawConfigSignature(workspace, digest, signature.data.signature)) {
    throw new Error("The integrations configuration signature did not verify.");
  }
  try { return { path, previous, digest, config: integrationsConfigSchema.parse(YAML.parse(body.toString("utf8")) as unknown) }; }
  catch { throw new Error("The signed integrations configuration could not be read. Check its settings and run `amc integrations sign`."); }
}

export function loadVerifiedIntegrationsConfig(workspace: string): IntegrationsConfig {
  return readIntegrationsSnapshot(workspace).config;
}

/** Sign the new configuration from the same verified pair the edit read. */
export async function updateIntegrationsConfigAsync(workspace: string, update: (config: IntegrationsConfig) => IntegrationsConfig) {
  const prepared = prepareIntegrationEdit(workspace, config => {
    if (!config) throw new Error("Signed integrations configuration is missing. Run `amc integrations init` first.");
    return update(config);
  });
  return prepared.publish(() => {});
}

/** Preview and CLI publish exactly the same canonical YAML and generation under the existing pair lock. */
export function prepareIntegrationEdit(workspace: string, update: (config: IntegrationsConfig | null) => IntegrationsConfig) {
  assertOwnerMode(workspace, "integrations sign");
  const path = integrationsConfigPath(workspace), sig = integrationsConfigSigPath(workspace);
  const prior = pathExists(path) || pathExists(sig) ? readIntegrationsSnapshot(workspace) : null;
  const previous = prior?.previous ?? captureOrgFiles([path, sig], workspace);
  const high = readHighWater(connectorGenerationKey(workspace));
  if (!prior && (high || previous.members.some(member => member.bytes !== null))) throw new Error("Missing signed configuration.");
  if (prior && (prior.config.integrations.connectorGeneration !== undefined || high)) {
    assertConnectorConfigGeneration(workspace, prior.config.integrations.connectorGeneration, prior.digest);
  }
  const next = integrationsConfigSchema.parse(update(prior?.config ?? null));
  const body = Buffer.from(YAML.stringify(next)), generation = stageConnectorGeneration(workspace, body, next);
  const bytes = generation?.bytes ?? body;
  return { next, previous, digest: sha256Hex(bytes), publish(check: () => void) {
    const pair = captureRawConfigPairForAsync(workspace, path, bytes, { previous, beforePublish: () => {
      assertOwnerMode(workspace, "integrations sign"); check(); generation?.assertCurrent();
    } });
    return publishIntegrationsConfigPair(pair, generation);
  } };
}

export function loadIntegrationsConfig(workspace: string): IntegrationsConfig {
  const path = integrationsConfigPath(workspace);
  if (!pathExists(path)) {
    throw new Error(`Integrations config missing: ${path}`);
  }
  return integrationsConfigSchema.parse(YAML.parse(readUtf8(path)) as unknown);
}

export function verifyIntegrationsConfigSignature(workspace: string): {
  valid: boolean;
  signatureExists: boolean;
  reason: string | null;
  path: string;
  sigPath: string;
} {
  const path = integrationsConfigPath(workspace), sigPath = integrationsConfigSigPath(workspace);
  const refuse = (reason: string, signatureExists = true) => ({ valid: false, signatureExists, reason, path, sigPath });
  if (!pathExists(path)) return refuse("integrations config missing", false);
  if (!pathExists(sigPath)) return refuse("integrations config signature missing", false);
  try {
    const sig = integrationsSignatureSchema.parse(JSON.parse(readContained(workspace, relative(workspace, sigPath), 64 * 1024).toString("utf8")) as unknown);
    const digest = sha256Hex(readContained(workspace, relative(workspace, path), 4 * 1024 * 1024));
    if (digest !== sig.digestSha256) return refuse("digest mismatch");
    if (!verifyRawConfigSignature(workspace, digest, sig.signature)) return refuse("signature verification failed");
    return { valid: true, signatureExists: true, reason: null, path, sigPath };
  } catch {
    return refuse("integrations config or signature could not be verified");
  }
}
