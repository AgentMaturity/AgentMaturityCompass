import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { getSigningKey, getPublicKeyPem, signHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import { assertKeysetComplete, boundProviderKey, keysetDeclared } from "../keys/keyset.js";
import { getPurposeKeyHistory, readHistory } from "../keys/signingKeys.js";
import { getVaultSecret, setVaultSecret } from "../vault/vault.js";
import { checkScopedEgress } from "../residency/checkEgress.js";
import { ensureDir, pathExists, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { captureRawConfigPairForAsync, withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { firstPolicyAvailable, hasPolicyReceipt } from "../config/firstSignedPolicy.js";
import { appendTransparencyEntryAttemptAsync } from "../transparency/asyncWorkspaceAppend.js";
import { assertOwnerMode } from "../mode/mode.js";
import { captureOrgPairs } from "../org/preparedOrgPairs.js";
import { vaultStatus } from "../vault/vault.js";

const alertsSchema = z.object({
  alerts: z.object({
    version: z.literal(1),
    channels: z.array(
      z.object({
        type: z.literal("webhook"),
        name: z.string().min(1),
        url: z.string().url(),
        secretRef: z.string().min(1)
      })
    ),
    rules: z.array(
      z.object({
        id: z.string().min(1),
        when: z.object({
          overallDropGte: z.number().min(0),
          layerDropGte: z.number().min(0),
          integrityDropGte: z.number().min(0),
          correlationDropBelow: z.number().min(0).max(1),
          assuranceDropBelow: z.record(z.string(), z.number().min(0).max(100)).default({})
        }),
        recordOnly: z.literal(true).optional(),
        actions: z.array(z.enum(["ALERT_OWNER", "FREEZE_EXECUTE", "CREATE_INCIDENT"])).min(1),
        freezeActionClasses: z
          .array(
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
          )
          .optional()
      }).refine(rule => !rule.recordOnly || (rule.actions.length === 1 && rule.actions[0] === "CREATE_INCIDENT"
        && rule.freezeActionClasses?.length === 0), "A record-only rule must only record an incident.")
    )
  })
});

export type AlertsConfig = z.infer<typeof alertsSchema>;

interface SignedDigest {
  digestSha256: string;
  signature: string;
  signedTs: number;
  signer: "auditor";
}

function alertsPath(workspace: string): string {
  return join(workspace, ".amc", "alerts.yaml");
}

function alertsSigPath(workspace: string): string {
  return `${alertsPath(workspace)}.sig`;
}

export function defaultAlertsConfig(): AlertsConfig {
  return alertsSchema.parse({
    alerts: {
      version: 1,
      channels: [
        {
          type: "webhook",
          name: "local-dev",
          url: "http://127.0.0.1:9999/webhook",
          secretRef: "vault:alerts/local-dev"
        }
      ],
      rules: [
        {
          id: "maturity-regression",
          when: {
            overallDropGte: 0.5,
            layerDropGte: 0.7,
            integrityDropGte: 0.15,
            correlationDropBelow: 0.9,
            assuranceDropBelow: {
              injection: 80,
              hallucination: 80
            }
          },
          actions: ["ALERT_OWNER", "FREEZE_EXECUTE", "CREATE_INCIDENT"],
          freezeActionClasses: ["DEPLOY", "WRITE_HIGH", "SECURITY"]
        }
      ]
    }
  });
}

const driftMarker = "# AMC drift setup v1 ";
const signedEvent = "DRIFT_POLICY_SIGNED";
const policyId = "drift-policy";

export class DriftSetupConflict extends Error {
  readonly code = "DRIFT_SETUP_CONFLICT";
}

function requireFirstRules(workspace: string) {
  if (firstPolicyAvailable(workspace, alertsPath(workspace), [signedEvent, "POLICY_PACK_APPLIED"])) return;
  if (verifyAlertsConfigSignature(workspace).valid)
    throw new DriftSetupConflict("This workspace already has drift rules. Reload to see them.");
  throw new DriftSetupConflict("Recover the signed drift rules and their history before trying again.");
}

function localRuleBytesForDigest(owner: string) {
  const config = alertsSchema.parse({ alerts: {
    version: 1, channels: [],
    rules: [{ id: "local-score-v1", recordOnly: true, actions: ["CREATE_INCIDENT"], freezeActionClasses: [],
      when: { overallDropGte: 0.5, layerDropGte: 0.7, integrityDropGte: 0.15, correlationDropBelow: 0, assuranceDropBelow: {} } }]
  } });
  const bytes = Buffer.from(driftMarker + "owner-sha256=" + owner + "\n" + YAML.stringify(config));
  return { bytes, config };
}

export function driftSetupStatus(workspace: string): "new" | "repair" | "ready" | "local" {
  if (firstPolicyAvailable(workspace, alertsPath(workspace), [signedEvent, "POLICY_PACK_APPLIED"])) return "new";
  try {
    const { bytes } = captureAlertsPair(workspace);
    const config = alertsSchema.parse(YAML.parse(bytes.toString("utf8")) as unknown);
    if (!config.alerts.rules.length) return "repair";
    const marker = bytes.toString("utf8").split("\n", 1)[0]!;
    const owner = marker.startsWith(driftMarker + "owner-sha256=") ? marker.slice((driftMarker + "owner-sha256=").length) : "";
    if (/^[a-f0-9]{64}$/.test(owner) && bytes.equals(localRuleBytesForDigest(owner).bytes)) return "local";
    return "ready";
  } catch { return "repair"; }
}

/** Approval is over the exact bytes, including this account's fingerprint. A preview
 * neither reserves a path nor signs a policy. A failed append leaves a held pair. */
export async function reviewLocalDriftRules(workspaceInput: string, ownerId: string, checkActor: () => void, approve?: string) {
  const workspace = resolve(workspaceInput);
  const beforePublish = () => {
    checkActor();
    if (!ownerId || process.env.AMC_NO_SIGN === "1") throw new DriftSetupConflict("A signed-in owner and a writable signing workspace are required.");
    assertOwnerMode(workspace, "alerts init");
  };
  beforePublish();
  requireFirstRules(workspace);
  const { bytes, config } = localRuleBytesForDigest(sha256Hex(ownerId));
  const digest = sha256Hex(bytes);
  if (approve === undefined) return { saved: false, digest, config };
  if (approve !== digest) throw new DriftSetupConflict("These rules or the owner changed. Review the rules again.");
  const path = alertsPath(workspace), previous = captureOrgPairs([path]);
  if (previous.members.some(member => member.bytes !== null)) throw new DriftSetupConflict("Reload and check the existing drift rules.");
  const pair = await captureRawConfigPairForAsync(workspace, path, bytes, { previous, beforePublish }).prepare();
  requireFirstRules(workspace);
  pair.publish();
  const current = () => { beforePublish(); pair.assertCurrent(); };
  current();
  await appendTransparencyEntryAttemptAsync({ workspace, type: signedEvent, agentId: "system",
    artifact: { kind: "policy", sha256: digest, id: policyId } }, { beforeCommit: current, beforeMember: current });
  current();
  if (driftSetupStatus(workspace) !== "local") throw new DriftSetupConflict("Reload and verify the saved drift rules before continuing.");
  return { saved: true, digest, config };
}

export function loadAlertsConfig(workspace: string): AlertsConfig {
  const path = alertsPath(workspace);
  if (!pathExists(path)) {
    throw new Error(`Alerts config not found: ${path}`);
  }
  return alertsSchema.parse(YAML.parse(readFileSync(path, "utf8")) as unknown);
}

export function signAlertsConfig(workspace: string): string {
  const path = alertsPath(workspace);
  const digest = sha256Hex(readFileSync(path));
  const signature = signHexDigest(digest, getSigningKey(workspace, "config-signature"));
  const payload: SignedDigest = {
    digestSha256: digest,
    signature,
    signedTs: Date.now(),
    signer: "auditor"
  };
  const sigPath = alertsSigPath(workspace);
  writeFileAtomic(sigPath, JSON.stringify(payload, null, 2), 0o644);
  return sigPath;
}

function captureAlertsPair(workspace: string): { bytes: Buffer; assertCurrent(): void } {
  const path = alertsPath(workspace), sigPath = alertsSigPath(workspace);
  let bytes: Buffer, sidecar: Buffer;
  try { bytes = readFileSync(path); sidecar = readFileSync(sigPath); }
  catch (cause) { throw new Error("alerts configuration pair is unreadable", { cause }); }
  const payload = JSON.parse(sidecar.toString("utf8")) as SignedDigest;
  if (sha256Hex(bytes) !== payload.digestSha256) throw new Error("digest mismatch");
  assertKeysetComplete(workspace);
  const keys = getPurposeKeyHistory(workspace, "config-signature");
  if (keysetDeclared(workspace) && boundProviderKey(workspace, "config-signature") === null) {
    const history = readHistory(workspace, "auditor", getPublicKeyPem(workspace, "auditor"));
    keys.push(...(history?.entries.filter(entry => entry.source === "imported").map(entry => entry.publicKeyPem) ?? []));
  }
  if (typeof payload.signature !== "string" || !verifyHexDigestAny(payload.digestSha256, payload.signature, keys))
    throw new Error("signature verification failed");
  const assertSetup = () => {
    if (bytes.subarray(0, driftMarker.length).equals(Buffer.from(driftMarker)) &&
      !hasPolicyReceipt(workspace, signedEvent, policyId, payload.digestSha256))
      throw new Error("The local drift rules have no verified signing event. Recover the signed history.");
  };
  assertSetup();
  return { bytes, assertCurrent() {
    assertSetup();
    let current: Buffer, signature: Buffer;
    try { current = readFileSync(path); signature = readFileSync(sigPath); }
    catch (cause) { throw new Error("alerts configuration pair changed or became unreadable while freeze signing was prepared", { cause }); }
    if (!bytes.equals(current) || !sidecar.equals(signature)) throw new Error("alerts configuration changed while freeze signing was prepared");
  } };
}

/** Internal same-read decision input; public signature verification does not newly require parsed YAML. */
export function captureVerifiedAlertsConfig(workspace: string): { config: AlertsConfig; assertCurrent(): void } {
  const pair = captureAlertsPair(workspace);
  return { config: alertsSchema.parse(YAML.parse(pair.bytes.toString("utf8")) as unknown), assertCurrent: pair.assertCurrent };
}

export function verifyAlertsConfigSignature(workspace: string): { valid: boolean; signatureExists: boolean; reason: string | null } {
  if (!pathExists(alertsPath(workspace))) return { valid: false, signatureExists: false, reason: "alerts config missing" };
  if (!pathExists(alertsSigPath(workspace))) return { valid: false, signatureExists: false, reason: "alerts signature missing" };
  try { captureAlertsPair(workspace); return { valid: true, signatureExists: true, reason: null }; }
  catch (error) { return { valid: false, signatureExists: true, reason: String(error) }; }
}

function secretKeyFromRef(ref: string): string {
  if (!ref.startsWith("vault:")) {
    throw new Error(`Unsupported secret ref: ${ref}`);
  }
  return ref.slice("vault:".length);
}

export function initAlertsConfig(workspace: string): { configPath: string; sigPath: string } {
  return withConfigSignaturePairLock(workspace, () => {
    assertOwnerMode(workspace, "alerts init");
    requireFirstRules(workspace);
    const path = alertsPath(workspace), config = defaultAlertsConfig();
    for (const channel of config.alerts.channels)
      setVaultSecret(workspace, secretKeyFromRef(channel.secretRef), randomBytes(16).toString("hex"), null);
    writeFileAtomic(path, YAML.stringify(config), 0o644);
    return { configPath: path, sigPath: signAlertsConfig(workspace) };
  });
}

/** Actual existing-file raw config-purpose signer; no body is rewritten. */
export async function signAlertsConfigAsync(workspaceInput: string, beforePublish?: () => void): Promise<string> {
  const workspace = resolve(workspaceInput), caller = beforePublish;
  const assertCurrent = () => {
    caller?.();
    if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode does not authorize alerts configuration signing");
  };
  assertCurrent();
  const pair = captureRawConfigPairForAsync(workspace, alertsPath(workspace), undefined, { beforePublish: assertCurrent });
  const prepared = await pair.prepare(), result = prepared.publish(); prepared.assertCurrent(); return result.sigPath;
}

/** Secret writes precede provider signing; attempted and returned persistence are distinct facts. */
class AlertsInitializationError extends Error {
  readonly code = "ALERTS_INITIALIZATION_INCOMPLETE";
  constructor(readonly attemptedSecretKeys: readonly string[], readonly returnedSecretKeys: readonly string[], cause: unknown) {
    super("alerts initialization did not complete; inspect secret persistence and nested publication before retrying", { cause });
    this.name = "AlertsInitializationError";
  }
}

export async function initAlertsConfigAsync(workspaceInput: string, beforePublish?: () => void): Promise<{ configPath: string; sigPath: string }> {
  const workspace = resolve(workspaceInput), caller = beforePublish;
  const maySign = () => {
    caller?.();
    assertOwnerMode(workspace, "alerts init");
    if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode does not authorize alerts configuration signing");
  };
  maySign();
  const path = alertsPath(workspace), previous = captureOrgPairs([path]), config = defaultAlertsConfig();
  requireFirstRules(workspace);
  const bytes = Buffer.from(YAML.stringify(config)), selected = new Map<string, string>();
  const attempted: string[] = [], returned: string[] = [];
  try {
    ensureDir(join(workspace, ".amc"));
    for (const channel of config.alerts.channels) {
      maySign();
      const key = secretKeyFromRef(channel.secretRef), secret = randomBytes(16).toString("hex");
      attempted.push(key); setVaultSecret(workspace, key, secret, null); returned.push(key); selected.set(key, secret);
    }
    const assertInputsCurrent = () => {
      maySign();
      if (!vaultStatus(workspace).unlocked) throw new Error("alerts secret vault is locked while signing");
      for (const [key, secret] of selected) if (getVaultSecret(workspace, key) !== secret)
        throw new Error("the selected alerts secret changed while configuration signing was prepared");
    };
    const pair = captureRawConfigPairForAsync(workspace, path, bytes, { previous, beforePublish: assertInputsCurrent });
    const prepared = await pair.prepare();
    requireFirstRules(workspace);
    const result = prepared.publish(); prepared.assertCurrent();
    return { configPath: result.path, sigPath: result.sigPath };
  } catch (cause) {
    if (attempted.length === 0) throw cause;
    throw new AlertsInitializationError(Object.freeze([...attempted]), Object.freeze([...returned]), cause);
  }
}

export interface AlertPayload {
  type: "AMC_ALERT";
  ruleId: string;
  agentId: string;
  runId: string;
  summary: string;
  links: {
    dashboard: string;
    report: string;
  };
  hashes: {
    reportSha256: string;
    bundleSha256: string;
  };
}

async function postWebhook(workspace: string, agentId: string, url: string, body: string, secret: string): Promise<void> {
  const parsed = new URL(url);
  const requestImpl = parsed.protocol === "https:" ? httpsRequest : httpRequest;
  const options = {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
      "x-amc-alert-secret": secret
    }
  };
  await new Promise<void>((resolvePromise, rejectPromise) => {
    checkScopedEgress(workspace, "callback", parsed.href, { agentId, dataClasses: null, purpose: null });
    const req = requestImpl(
      parsed,
      options,
      (res) => {
        const status = res.statusCode ?? 500;
        if (status >= 200 && status < 300) {
          resolvePromise();
          return;
        }
        rejectPromise(new Error(`alert webhook failed with HTTP ${status}`));
      }
    );
    req.on("error", rejectPromise);
    req.write(body);
    req.end();
  });
}

export async function dispatchAlert(workspace: string, payload: AlertPayload): Promise<void> {
  const capturedWorkspace = workspace.trim() ? resolve(workspace) : workspace;
  const agentId = payload.agentId;
  const config = captureVerifiedAlertsConfig(capturedWorkspace).config;
  const body = JSON.stringify(payload);
  for (const channel of config.alerts.channels) {
    const secret = getVaultSecret(capturedWorkspace, secretKeyFromRef(channel.secretRef));
    if (!secret) {
      throw new Error(`missing vault secret for channel ${channel.name}`);
    }
    await postWebhook(capturedWorkspace, agentId, channel.url, body, secret);
  }
}

export async function sendTestAlert(workspace: string): Promise<void> {
  const payload: AlertPayload = {
    type: "AMC_ALERT",
    ruleId: "test-alert",
    agentId: "default",
    runId: "test",
    summary: "AMC alert test payload",
    links: {
      dashboard: "http://127.0.0.1:4173",
      report: ".amc/reports/latest.md"
    },
    hashes: {
      reportSha256: sha256Hex("test-report"),
      bundleSha256: sha256Hex("test-bundle")
    }
  };
  await dispatchAlert(workspace, payload);
}
