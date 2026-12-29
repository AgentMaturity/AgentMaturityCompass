import { bytesWithoutPictures } from "./pictureTokens.js";
import { policyParser } from "../config/policyParser.js";
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";
import { z } from "zod";
import { getSigningKey, getPublicKeyPem, signHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { writerStore } from "../ledger/ledgerConnection.js";
import { assertKeysetComplete, boundProviderKey, keysetDeclared } from "../keys/keyset.js";
import { getPurposeKeyHistory, readHistory, getSigningPublicKeyPem, assertSigningKeyUsable } from "../keys/signingKeys.js";
import { publicKeyFromPrivate } from "../crypto/keyHistoryEnvelope.js";
import { canonicalSigningKey, verifyWithKey } from "../keys/algorithmPolicy.js";
import { keyPolicy, loadKeysConfig } from "../keys/keysConfig.js";
import { KeyProviderError } from "../keys/provider.js";
import { capturePurposePublication, assertPurposePublicationCurrent } from "../keys/purposePublication.js";
import { signWithPurposeKey } from "../keys/purposeProviders.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { captureOrgPairs, captureOrgFiles, assertOrgPairsCurrent, orgPairBytes } from "../org/preparedOrgPairs.js";
import { canonicalize } from "../utils/json.js";
import { vaultStatus } from "../vault/vault.js";
import { pathExists, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { assertStartingFile } from "../utils/startingFile.js";
import type { ActionClass, EvidenceEvent } from "../types.js";
import { projectBudgetUsage, readBudgetEvents, type BudgetProjectionOptions, type BudgetUsage } from "./nativeBudgetUsage.js";
import type { TrustContext } from "../trust/trustContext.js";
import { nativeUsdUnits } from "./nativeUsdAmount.js";
import { VAULT_LOCKED_NO_SIGN_MESSAGE } from "../vault/vaultLockedError.js";

const actionClassSchema = z.enum([
  "READ_ONLY",
  "WRITE_LOW",
  "WRITE_HIGH",
  "DEPLOY",
  "SECURITY",
  "FINANCIAL",
  "NETWORK_EXTERNAL",
  "DATA_EXPORT",
  "IDENTITY"
]);

export const budgetsSchema = z.object({
  budgets: z.object({
    version: z.literal(1),
    perAgent: z.record(z.string(), 
      z.object({
        unknownTokenUsage: z.enum(["BLOCK", "ALLOW_WITH_WARNING"]).optional(),
        /** Signed by `amc budgets reset --accept-unknown`: unknown usage recorded before this time no longer blocks. */
        acceptUnknownUsageBefore: z.iso.datetime().optional(),
        daily: z.object({
          maxLlmRequests: z.number().int().positive(),
          maxLlmTokens: z.number().int().positive(),
          // Omission explicitly selects token/count budgets without a hard USD envelope.
          maxCostUsd: z.number().finite().positive().nullable().default(null),
          maxToolExecutes: z.partialRecord(actionClassSchema, z.number().int().min(0))
        }),
        /** Auditor-attested worst-case price for the entire bounded request, not an indicative catalog estimate. */
        nativeUsdBounds: z.array(z.object({
          providerId: z.string().min(1), model: z.string().min(1), encoderId: z.string().min(1), encoderVersion: z.number().int().positive(),
          endpoint: z.url().refine(value => { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password && !url.hash; }),
          maxRequestBytes: z.number().int().positive().max(32 * 1024 * 1024), maxOutputTokens: z.number().int().positive(),
          maxCostUsd: z.number().finite().positive(), source: z.string().min(1), expiresAt: z.iso.datetime()
        })).optional(),
        perMinute: z.object({
          maxLlmRequests: z.number().int().positive(),
          maxLlmTokens: z.number().int().positive()
        }),
        consequences: z.object({
          onExceed: z.array(
            z.object({
              action: z.enum(["DOWNGRADE_TO_SIMULATE", "FREEZE_EXECUTE", "ALERT_OWNER"]),
              actionClasses: z.array(actionClassSchema).optional()
            })
          )
        })
      })
    )
  })
});

export type BudgetsConfig = z.infer<typeof budgetsSchema>;

interface SignedDigest {
  digestSha256: string;
  signature: string;
  signedTs: number;
  signer: "auditor";
}

export function budgetsPath(workspace: string): string {
  return join(workspace, ".amc", "budgets.yaml");
}

export function budgetsSigPath(workspace: string): string {
  return `${budgetsPath(workspace)}.sig`;
}

export function defaultBudgets(agentId = "default"): BudgetsConfig {
  return budgetsSchema.parse({
    budgets: {
      version: 1,
      perAgent: {
        [agentId]: {
          daily: {
            maxLlmRequests: 500,
            maxLlmTokens: 5_000_000,
            maxToolExecutes: {
              READ_ONLY: 500,
              WRITE_LOW: 50,
              WRITE_HIGH: 5,
              DEPLOY: 3,
              SECURITY: 0,
              FINANCIAL: 0,
              NETWORK_EXTERNAL: 20,
              DATA_EXPORT: 2,
              IDENTITY: 2
            }
          },
          perMinute: {
            maxLlmRequests: 60,
            maxLlmTokens: 200_000
          },
          consequences: {
            onExceed: [
              { action: "DOWNGRADE_TO_SIMULATE" },
              { action: "FREEZE_EXECUTE", actionClasses: ["DEPLOY", "WRITE_HIGH", "SECURITY"] },
              { action: "ALERT_OWNER" }
            ]
          }
        }
      }
    }
  });
}

export function loadBudgetsConfig(workspace: string): BudgetsConfig {
  const path = budgetsPath(workspace);
  if (!pathExists(path)) {
    throw new Error(`Budgets config not found: ${path}`);
  }
  return budgetsSchema.parse(YAML.parse(readFileSync(path, "utf8")) as unknown);
}

export class BudgetsPublicationError extends Error {
  readonly code = "BUDGETS_PARTIAL";
  constructor(readonly publishedPaths: readonly string[], readonly attemptedPath: string, cause: unknown) {
    super("budget publication is incomplete; earlier members remain committed", { cause }); this.name = "BudgetsPublicationError";
  }
}

/** Fixed raw config-purpose authority, captured before any prerequisite await. No fabricated checked signature. */
function budgetAuthority(workspace: string) {
  const captured = capturePurposePublication(workspace, "config-signature");
  const bound = boundProviderKey(workspace, "config-signature"), holder = bound?.binding.provider ?? "file";
  const publicKeyPem = bound?.publicKeyPem ?? getSigningPublicKeyPem(workspace, "config-signature"), identity = canonicalSigningKey(publicKeyPem);
  if (identity === null) throw new KeyProviderError("KEY_PROVIDER_KEY_REFUSED", holder, "the original budget signing key is unsupported");
  const assertCurrent = () => {
    const current = assertKeysetComplete(workspace), policy = keyPolicy(loadKeysConfig(workspace));
    if (current === null || canonicalize(current) !== captured.keyset || !policy.allowed.includes(identity.algorithm) || (holder === "file" && policy.requireNonExportable))
      throw new KeyProviderError("KEY_PROVIDER_KEY_REFUSED", holder, "the original budget purpose authority changed or is refused");
    assertSigningKeyUsable(workspace, "config-signature", publicKeyPem, holder);
    if (holder === "file") {
      if (!vaultStatus(workspace).unlocked) throw new Error(VAULT_LOCKED_NO_SIGN_MESSAGE);
      if (publicKeyFromPrivate(getSigningKey(workspace, "config-signature")) !== publicKeyPem)
        throw new KeyProviderError("KEY_PROVIDER_KEY_REFUSED", "file", "the original budget purpose key changed");
    }
  };
  assertCurrent(); return { captured, publicKeyPem, assertCurrent };
}

/** Internal fixed budgets writer, absent from root SDK. Call before the operation's FIRST await. */
export function captureBudgetsPublication(workspace: string, beforePublish: () => void = () => {}) {
  beforePublish(); const original = budgetAuthority(workspace), path = budgetsPath(workspace), sigPath = budgetsSigPath(workspace);
  const before = captureOrgPairs([path]), currentBytes = orgPairBytes(before, path); let expected = before, preparedOnce = false;
  const assertCurrent = () => { beforePublish(); original.assertCurrent(); assertOrgPairsCurrent(expected); };
  const plan = (replacement?: Uint8Array) => {
    const bytes = replacement === undefined ? currentBytes === null ? null : Buffer.from(currentBytes) : Buffer.from(replacement);
    if (bytes === null) throw new Error(`Budgets config not found: ${path}`);
    budgetsSchema.parse(YAML.parse(bytes.toString("utf8")) as unknown);
    return { bytes, replacesBody: replacement !== undefined, digestSha256: sha256Hex(bytes) };
  };
  const prepared = (planned: ReturnType<typeof plan>, signature: string, assertSignature: () => void, assertInputsCurrent: () => void = () => {}) => {
    const signatureBytes = Buffer.from(JSON.stringify({ digestSha256: planned.digestSha256, signature, signedTs: Date.now(), signer: "auditor" } satisfies SignedDigest, null, 2));
    let returned = false;
    const current = () => { beforePublish(); assertInputsCurrent(); original.assertCurrent(); assertSignature(); assertOrgPairsCurrent(expected); };
    return Object.freeze({ path, sigPath, bytes: Buffer.from(planned.bytes), assertCurrent: current,
      publish(options: { beforeMember?: (path: string) => void; recorded?: (path: string) => void; afterPublish?: () => void } = {}) {
        if (returned) throw new Error("budget publication handle has already returned; capture a new operation");
        return withControlFileLock({ root: join(workspace, ".amc"), name: "budgets-writer", operation: () => {
          current(); const published: string[] = []; let attemptedPath = relative(workspace, path);
          try {
            for (const member of planned.replacesBody ? [{ path, bytes: planned.bytes }, { path: sigPath, bytes: signatureBytes }] : [{ path: sigPath, bytes: signatureBytes }]) {
              attemptedPath = relative(workspace, member.path); options.beforeMember?.(member.path);
              // External negative/input callbacks precede fixed authority and exact destination CAS.
              current(); writeFileAtomic(member.path, member.bytes, 0o644); published.push(attemptedPath);
              const own = captureOrgFiles([member.path]), actual = own.members[0]!;
              if (actual.mode !== 0o644 || actual.bytes === null || !actual.bytes.equals(member.bytes)) throw new Error("returned budget member differs from its prepared bytes");
              expected = { members: expected.members.map(previous => previous.path === member.path ? actual : previous) };
              options.recorded?.(member.path);
            }
            current();
            // The console records the completed pair under the same lock. Restore only our own
            // bytes on a failed audit, never a later writer's. A process crash can still interrupt the pair.
            if (options.afterPublish) {
              try { options.afterPublish(); }
              catch (error) {
                assertOrgPairsCurrent(expected);
                for (const old of before.members) if (old.bytes !== null) writeFileAtomic(old.path, old.bytes, old.mode ?? 0o644);
                throw error;
              }
            }
            returned = true; return { configPath: path, sigPath };
          } catch (cause) { throw new BudgetsPublicationError(Object.freeze([...published]), attemptedPath, cause); }
        } });
      }
    });
  };
  return Object.freeze({ bytes: currentBytes === null ? null : Buffer.from(currentBytes), assertCurrent,
    prepareLocal(replacement?: Uint8Array) {
      if (preparedOnce) throw new Error("budget writer already prepared its operation"); preparedOnce = true;
      const planned = plan(replacement); assertCurrent();
      const signature = signHexDigest(planned.digestSha256, getSigningKey(workspace, "config-signature"));
      const assertSignature = () => { if (!verifyWithKey(Buffer.from(planned.digestSha256, "hex"), original.publicKeyPem, Buffer.from(signature, "base64")))
        throw new Error("prepared budget signature is not from the original config authority"); };
      assertCurrent(); assertSignature(); return prepared(planned, signature, assertSignature);
    },
    async prepareAsync(replacement?: Uint8Array, assertInputsCurrent: () => void = () => {}) {
      if (preparedOnce) throw new Error("budget writer already prepared its operation"); preparedOnce = true;
      const planned = plan(replacement), beforeSign = () => { beforePublish(); assertInputsCurrent(); original.assertCurrent(); assertOrgPairsCurrent(expected); }; beforeSign();
      const signed = await signWithPurposeKey(workspace, "config-signature", Buffer.from(planned.digestSha256, "hex"), { beforeSign });
      beforeSign(); const assertSignature = () => { original.assertCurrent(); assertPurposePublicationCurrent(workspace, original.captured, signed); };
      assertSignature(); return prepared(planned, signed.signature.toString("base64"), assertSignature, assertInputsCurrent);
    }
  });
}

export function signBudgetsConfig(workspace: string): string {
  return captureBudgetsPublication(workspace).prepareLocal().publish().sigPath;
}
export async function signBudgetsConfigAsync(workspace: string): Promise<string> {
  return (await captureBudgetsPublication(workspace).prepareAsync()).publish().sigPath;
}
export function verifyBudgetsConfigSignature(workspace: string, content?: Buffer): {
  valid: boolean;
  signatureExists: boolean;
  reason: string | null;
  path: string;
  sigPath: string;
} {
  const path = budgetsPath(workspace);
  const sigPath = budgetsSigPath(workspace);
  if (!pathExists(path)) {
    return { valid: false, signatureExists: false, reason: "budgets config missing", path, sigPath };
  }
  if (!pathExists(sigPath)) {
    return { valid: false, signatureExists: false, reason: "budgets signature missing", path, sigPath };
  }
  try {
    const payload = JSON.parse(readFileSync(sigPath, "utf8")) as SignedDigest;
    const digest = sha256Hex(content ?? readFileSync(path));
    if (digest !== payload.digestSha256) {
      return { valid: false, signatureExists: true, reason: "digest mismatch", path, sigPath };
    }
    assertKeysetComplete(workspace);
    const keys = getPurposeKeyHistory(workspace, "config-signature");
    if (keysetDeclared(workspace) && boundProviderKey(workspace, "config-signature") === null) {
      const history = readHistory(workspace, "auditor", getPublicKeyPem(workspace, "auditor"));
      keys.push(...(history?.entries.filter(entry => entry.source === "imported").map(entry => entry.publicKeyPem) ?? []));
    }
    const valid = typeof payload.signature === "string" && verifyHexDigestAny(digest, payload.signature, keys);
    return {
      valid,
      signatureExists: true,
      reason: valid ? null : "signature verification failed",
      path,
      sigPath
    };
  } catch (error) {
    return {
      valid: false,
      signatureExists: true,
      reason: String(error),
      path,
      sigPath
    };
  }
}

/** Admission parses the exact bytes whose signature it verified. */
export function loadVerifiedBudgetsConfig(workspace: string): BudgetsConfig {
  const bytes = readFileSync(budgetsPath(workspace));
  if (!verifyBudgetsConfigSignature(workspace, bytes).valid) throw new Error("budgets config is not verifiable");
  return budgetsSchema.parse(YAML.parse(bytes.toString("utf8")) as unknown);
}

/** Tokens a model request can be billed at most: its bytes, an allowance for the provider's own prompt wrapping, its output limit. */
const PROVIDER_WRAPPING_ALLOWANCE = 4096; // ponytail: fixed allowance; a per-provider figure if one ever proves larger
// Top-level fields AMC's native encoders write that do not let a request spend past its output limit. Any other field
// (a count such as `n`, stored state such as `previous_response_id` or `cachedContent`, a server tool) means no estimate.
const CEILING_FIELDS = new Set(["model", "messages", "system", "tools", "tool_choice", "parallel_tool_calls", "stream", "stream_options",
  "input", "instructions", "store", "text", "reasoning", "reasoning_effort", "reasoning_format", "thinking", "output_config", "contents", "systemInstruction", "generationConfig",
  "toolConfig", "options", "think", "format", "keep_alive", "temperature", "top_p", "top_k", "stop", "seed", "response_format",
  "presence_penalty", "frequency_penalty", "prompt_cache_key", "prompt_cache_retention",
  "max_tokens", "max_completion_tokens", "max_output_tokens", "n", "best_of",
  // The faster way costs more dollars and not more tokens. The limit in dollars does not take it.
  "speed", "service_tier",
  // Mistral's word for the seed.
  "random_seed"]);
const GEMINI_CONFIG_FIELDS = new Set(["maxOutputTokens", "temperature", "topP", "topK", "stopSequences", "candidateCount", "thinkingConfig", "responseMimeType"]);
const OLLAMA_OPTION_FIELDS = new Set(["num_predict", "num_ctx", "seed", "temperature", "top_k", "top_p", "min_p", "typical_p",
  "repeat_last_n", "repeat_penalty", "presence_penalty", "frequency_penalty", "stop"]);
// Content the provider reads from elsewhere (an uploaded file, a cache, a web address) is not in the bytes counted.
const STORED_CONTENT_FIELDS = new Set(["previous_response_id", "conversation", "cached_content", "cachedContent", "file_id", "file_url", "file_uri", "fileUri", "fileData"]);

const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const onlyKnown = (value: unknown, known: Set<string>) => value === undefined || (record(value) && Object.keys(value).every(key => known.has(key)));
// ponytail: a tool call whose arguments carry a web address also counts as remote content; harmless, it only blocks when unanswered.
function readsStoredContent(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(readsStoredContent);
  if (!record(value)) return false;
  return Object.entries(value).some(([key, inner]) => STORED_CONTENT_FIELDS.has(key)
    || ((key === "url" || key === "image_url") && typeof inner === "string" && !inner.startsWith("data:")) || readsStoredContent(inner));
}

/**
 * The upper estimate for a request body AMC's native agent wrote, or null when nothing in the body is known to bound
 * its usage: no output limit, more than one answer asked for, a field this function does not know, or content read
 * from elsewhere. Only for bodies AMC encoded itself; a client's body through the gateway gets no estimate.
 */
export function requestTokenCeiling(requestBody: Buffer, url?: string): number | null {
  let body: unknown;
  try { body = JSON.parse(requestBody.toString("utf8")); } catch { return null; }
  if (!record(body)) return null;
  const config = body.generationConfig, options = body.options;
  // Ollama refusing a long prompt cannot raise its output limit.
  const refusesLongChat = body.truncate === false && record(options) && Number.isSafeInteger(options.num_predict) && Number(options.num_predict) > 0;
  if (!Object.keys(body).every(key => CEILING_FIELDS.has(key) || (key === "truncate" && refusesLongChat))) return null;
  if (!onlyKnown(config, GEMINI_CONFIG_FIELDS) || !onlyKnown(options, OLLAMA_OPTION_FIELDS) || readsStoredContent(body)) return null;
  const configValue = (key: string) => (record(config) ? config[key] : undefined);
  if ([body.n, body.best_of, configValue("candidateCount")].some(count => count !== undefined && count !== 1)) return null;
  // Every output limit an AMC encoder writes; a thinking budget is added in case a provider counts it apart.
  const limits = [body.max_tokens, body.max_completion_tokens, body.max_output_tokens, record(options) ? options.num_predict : undefined, configValue("maxOutputTokens")]
    .filter((value): value is number => Number.isSafeInteger(value) && (value as number) > 0);
  if (limits.length === 0) return null;
  const thinkingConfig = configValue("thinkingConfig"), thinking = record(thinkingConfig) ? thinkingConfig.thinkingBudget : undefined;
  if (thinking === -1 || (record(thinkingConfig) && thinkingConfig.thinkingLevel !== undefined)) return null; // thinking of no stated size
  // A token is at least one byte for byte-level tokenizers, so the bytes sent bound the input. A picture has its own number.
  return bytesWithoutPictures(requestBody, body, url) + PROVIDER_WRAPPING_ALLOWANCE + Math.max(...limits) + (Number.isSafeInteger(thinking) && (thinking as number) > 0 ? thinking as number : 0);
}

function startingFile(workspace: string, starting: BudgetsConfig): Buffer {
  const bytes = Buffer.from(YAML.stringify(starting));
  assertStartingFile(workspace, budgetsPath(workspace), bytes, "amc budgets sign");
  return bytes;
}
/** `starting`: the numbers of a new folder (startingBudgets.ts). Without them the careful ones are written. */
export function initBudgets(workspace: string, agentId = "default", starting = defaultBudgets(agentId)): { configPath: string; sigPath: string } {
  return captureBudgetsPublication(workspace).prepareLocal(startingFile(workspace, starting)).publish();
}
export async function initBudgetsAsync(workspace: string, agentId = "default", starting = defaultBudgets(agentId)): Promise<{ configPath: string; sigPath: string }> {
  return (await captureBudgetsPublication(workspace).prepareAsync(startingFile(workspace, starting))).publish();
}

export function budgetForAgent(config: BudgetsConfig, agentId: string): BudgetsConfig["budgets"]["perAgent"][string] | null {
  const explicit = config.budgets.perAgent[agentId];
  if (explicit) {
    return explicit;
  }
  const fallback = config.budgets.perAgent.default;
  return fallback ?? null;
}

type AgentBudget = BudgetsConfig["budgets"]["perAgent"][string];
export function acceptUnknownOption(budget: AgentBudget | null): BudgetProjectionOptions {
  return budget?.acceptUnknownUsageBefore === undefined ? {} : { acceptUnknownBefore: Date.parse(budget.acceptUnknownUsageBefore) };
}

/** Counters combine verified native and legacy evidence; numeric usage is a known subtotal. */
export function budgetUsageSnapshot(workspace: string, agentId: string, now = Date.now(), options: { trust?: TrustContext; ledger?: Ledger } & BudgetProjectionOptions = {}): BudgetUsage {
  return projectBudgetUsage(readBudgetEvents(workspace, options.ledger, options), agentId, now, options);
}

/**
 * The owner's recorded decision to go on after requests whose usage AMC cannot bound: signs `acceptUnknownUsageBefore`
 * (now) into the budget entry that applies to the agent, through the same signing path as `amc budgets sign`. Limits are
 * unchanged, and requests recorded later still block when their usage is unknown.
 */
export async function acceptUnknownUsageAsync(workspace: string, agentId: string, now = new Date()): Promise<{ entry: string; acceptedBefore: string }> {
  const publication = captureBudgetsPublication(workspace);
  if (publication.bytes === null) throw new Error(`Budgets config not found: ${budgetsPath(workspace)}`);
  // Sign only on top of what the owner already signed: an edited or unsigned file is refused, never re-signed here.
  const signature = verifyBudgetsConfigSignature(workspace, publication.bytes);
  if (!signature.valid) {
    throw new Error(`.amc/budgets.yaml does not match its signature (${signature.reason ?? "unknown reason"}), so nothing was signed. Run amc budgets verify; if the file was changed on purpose, review it and run amc budgets sign, then run this again.`);
  }
  const document = YAML.parseDocument(publication.bytes.toString("utf8"));
  const signedJs = document.toJS() as Record<string, unknown>;
  const config = budgetsSchema.parse(signedJs);
  const entry = config.budgets.perAgent[agentId] ? agentId : config.budgets.perAgent.default ? "default" : null;
  if (entry === null) throw new Error(`No budget applies to agent ${agentId}; nothing to accept.`);
  const acceptedBefore = now.toISOString();
  document.setIn(["budgets", "perAgent", entry, "acceptUnknownUsageBefore"], acceptedBefore);
  const next = Buffer.from(document.toString());
  assertOnlyAcceptanceChanged(signedJs, YAML.parse(next.toString("utf8")) as unknown, entry, acceptedBefore);
  (await publication.prepareAsync(next)).publish();
  return { entry, acceptedBefore };
}

/** The acceptance may change one field only; anything else would be signed without the owner reviewing it. */
function assertOnlyAcceptanceChanged(signed: Record<string, unknown>, next: unknown, entry: string, acceptedBefore: string): void {
  const budgetsNode = signed.budgets as { perAgent: Record<string, Record<string, unknown>> };
  const expected = { ...signed, budgets: { ...budgetsNode, perAgent: { ...budgetsNode.perAgent, [entry]: { ...budgetsNode.perAgent[entry], acceptUnknownUsageBefore: acceptedBefore } } } };
  if (!isDeepStrictEqual(next, expected)) throw new Error("Signing the acceptance would change more than budgets.perAgent." + entry + ".acceptUnknownUsageBefore, so nothing was signed. Run amc budgets verify and review .amc/budgets.yaml.");
}

/** The commands that let a person continue, one per kind of block. */
function budgetNextSteps(agentId: string, reasons: readonly string[], unknownBlocked: boolean): string[] {
  const next: string[] = [];
  if (reasons.includes("budgets config signature invalid")) next.push("Run amc budgets verify; if .amc/budgets.yaml was edited on purpose, review it and run amc budgets sign.");
  if (unknownBlocked) next.push(`Check what the earlier requests did, then accept their unknown usage: amc budgets reset --agent ${agentId} --accept-unknown`);
  if (reasons.some(reason => reason.startsWith("per-minute"))) next.push("Wait a minute: per-minute limits count the last 60 seconds.");
  if (reasons.some(reason => reason.startsWith("daily"))) next.push(`Wait until the local budget day ends (midnight), or raise the limit on purpose: edit budgets.perAgent.${agentId} in .amc/budgets.yaml, then run amc budgets sign.`);
  if (reasons.some(reason => reason.startsWith("USD exposure"))) next.push("Earlier requests have no price ceiling; see docs/BUDGETS.md (USD limits) before the next paid request.");
  return next;
}

/** `options.ledger`: read through this open ledger, for a caller that decides and writes in one transaction. */
export function evaluateBudgetStatus(workspace: string, agentId: string, now = Date.now(), options: { trust?: TrustContext; ledger?: Ledger } = {}): BudgetStatus {
  return budgetStatus(workspace, agentId, extra => budgetUsageSnapshot(workspace, agentId, now, { ...options, ...extra }));
}

/** Display only. All agents share one verified snapshot. Admission always uses evaluateBudgetStatus. */
export function fleetBudgetStatuses(workspace: string, agents: readonly string[], now: number, rows: readonly EvidenceEvent[]): {
  statuses: Map<string, BudgetStatus>; latestTs: number
} {
  const statuses = new Map(agents.map(id => [id, budgetStatus(workspace, id, extra => projectBudgetUsage(rows, id, now, extra))] as const));
  return { statuses, latestTs: rows.reduce((latest, row) => Math.max(latest, row.ts), 0) };
}

const parseBudgets = policyParser(budgetsSchema);

function budgetStatus(workspace: string, agentId: string, usageFor: (options?: BudgetProjectionOptions) => BudgetUsage): BudgetStatus {
  const nativeAdmissionPolicy = (unknownTokenUsage: "BLOCK" | "ALLOW_WITH_WARNING" = "BLOCK", usd = true, acceptUnknownUsageBefore: string | null = null) => ({ unknownTokenUsage, tokenLimit: "between-dispatch-threshold" as const, costLimit: usd ? "signed-request-reservations" as const : "disabled" as const, acceptUnknownUsageBefore });
  let policyBytes: Buffer | undefined;
  try { policyBytes = readFileSync(budgetsPath(workspace)); } catch { /* Preserve the existing invalid/missing policy status branch. */ }
  const signature = policyBytes === undefined ? { valid: false } : verifyBudgetsConfigSignature(workspace, policyBytes);
  if (!signature.valid) {
    const reasons = ["budgets config signature invalid"];
    return {
      ok: false,
      reasons,
      next: budgetNextSteps(agentId, reasons, false),
      exceededActionClasses: ["DEPLOY", "WRITE_HIGH", "SECURITY"],
      usedUpActionClasses: [],
      usage: usageFor(),
      budgetConfigValid: false,
      nativeAdmissionPolicy: nativeAdmissionPolicy()
    };
  }

  const config = parseBudgets(workspace, policyBytes!);
  const budget = budgetForAgent(config, agentId);
  if (!budget) {
    return {
      ok: true,
      reasons: [],
      next: [],
      exceededActionClasses: [],
      usedUpActionClasses: [],
      usage: usageFor(),
      budgetConfigValid: true,
      nativeAdmissionPolicy: nativeAdmissionPolicy()
    };
  }
  const usage = usageFor(acceptUnknownOption(budget));
  const reasons: string[] = [];
  const exceededActionClasses: ActionClass[] = [], usedUpActionClasses: ActionClass[] = [];
  if (budget.daily.maxCostUsd !== null && usage.daily.llmUnreservedCostRequests > 0) {
    reasons.push("USD exposure is unknown for prior dispatches without request reservations");
  }
  // The same test native admission makes, so status never says ok while the agent is refused.
  const unknown = Math.max(usage.daily.blockingUnknownLlmTokenRequests, usage.minute.blockingUnknownLlmTokenRequests);
  const unknownBlocked = budget.unknownTokenUsage !== "ALLOW_WITH_WARNING" && unknown > 0;
  if (unknownBlocked) {
    reasons.push(`new model requests are refused: ${unknown} earlier request(s) ended without a usage report and with no upper estimate to count instead (no output limit was set, or the record is older)`);
  }

  if (usage.minute.llmRequests > budget.perMinute.maxLlmRequests) {
    reasons.push(`per-minute llm requests exceeded (${usage.minute.llmRequests} > ${budget.perMinute.maxLlmRequests})`);
  }
  if (usage.minute.llmTokens > budget.perMinute.maxLlmTokens) {
    reasons.push(`per-minute llm tokens exceeded (${usage.minute.llmTokens} > ${budget.perMinute.maxLlmTokens})`);
  }
  if (usage.daily.llmRequests > budget.daily.maxLlmRequests) {
    reasons.push(`daily llm requests exceeded (${usage.daily.llmRequests} > ${budget.daily.maxLlmRequests})`);
  }
  if (usage.daily.llmTokens > budget.daily.maxLlmTokens) {
    reasons.push(`daily llm tokens exceeded (${usage.daily.llmTokens} > ${budget.daily.maxLlmTokens})`);
  }
  if (budget.daily.maxCostUsd !== null && BigInt(usage.daily.llmBudgetCostUnits) > nativeUsdUnits(budget.daily.maxCostUsd, false)) {
    reasons.push(`daily llm cost exceeded including reserved exposure (${usage.daily.llmBudgetCostUsd} > ${budget.daily.maxCostUsd})`);
  }
  for (const [actionClass, max] of Object.entries(budget.daily.maxToolExecutes) as Array<[ActionClass, number]>) {
    const actual = usage.daily.toolExecutes[actionClass] ?? 0;
    if (actual + (usage.daily.toolPending[actionClass] ?? 0) >= max) usedUpActionClasses.push(actionClass);
    if (actual > max) {
      reasons.push(`daily tool executes exceeded for ${actionClass} (${actual} > ${max})`);
      exceededActionClasses.push(actionClass);
    }
  }

  const shares: [NearestLimit["what"], number, number | null | undefined][] = [["requests", usage.daily.llmRequests, budget.daily.maxLlmRequests],
    ...(usage.daily.blockingUnknownLlmTokenRequests > 0 ? [] : [["tokens", usage.daily.llmTokens, budget.daily.maxLlmTokens] as ["tokens", number, number]]),
    ...(usage.daily.llmUnreservedCostRequests > 0 ? [] : [["dollars", usage.daily.llmBudgetCostUsd, budget.daily.maxCostUsd] as ["dollars", number, number | null]]),
    ...Object.entries(budget.daily.maxToolExecutes).map(([kind, most]): ["actions", number, number] => ["actions", usage.daily.toolExecutes[kind as ActionClass] ?? 0, most])];
  const nearest = shares.flatMap(([what, used, most]) => most ? [{ what, percent: Math.floor(used / most * 100) }] : []).sort((one, two) => two.percent - one.percent)[0];

  return {
    ok: reasons.length === 0,
    ...(nearest === undefined ? {} : { nearest }),
    reasons,
    next: budgetNextSteps(agentId, reasons, unknownBlocked),
    exceededActionClasses: [...new Set(exceededActionClasses)],
    usedUpActionClasses,
    usage,
    budgetConfigValid: true,
    nativeAdmissionPolicy: nativeAdmissionPolicy(budget.unknownTokenUsage, budget.daily.maxCostUsd !== null, budget.acceptUnknownUsageBefore ?? null)
  };
}

/** Why the next action of this kind is refused by the number of the workspace, in the words AMC's own agent gets, or null. */
export const dailyToolBudgetRefusal = (status: Pick<BudgetStatus, "usedUpActionClasses">, actionClass: ActionClass): string | null =>
  status.usedUpActionClasses.includes(actionClass) ? `daily tool budget exhausted for ${actionClass}` : null;

/** How much of a number of the day is used, in whole percent. A number that AMC cannot count is not among them. */
export interface NearestLimit { readonly what: "requests" | "tokens" | "dollars" | "actions"; readonly percent: number }

type BudgetStatus = {
  /** The fullest limit of the day, when there is one. */
  nearest?: NearestLimit;
  ok: boolean;
  reasons: string[];
  /** What to run or wait for to continue, in plain words; empty when nothing blocks. */
  next: string[];
  /** The kinds of action that already went past their number. */
  exceededActionClasses: ActionClass[];
  /** The kinds of which none is left today, so that the next one is refused. Open calls count, as in native admission. */
  usedUpActionClasses: ActionClass[];
  usage: ReturnType<typeof budgetUsageSnapshot>;
  budgetConfigValid: boolean;
  nativeAdmissionPolicy: { unknownTokenUsage: "BLOCK" | "ALLOW_WITH_WARNING"; tokenLimit: "between-dispatch-threshold"; costLimit: "signed-request-reservations" | "disabled"; acceptUnknownUsageBefore: string | null };
};

export function resetBudgetDay(params: {
  workspace: string;
  agentId: string;
  day: string;
}): string {
  const date = new Date(`${params.day}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid --day format: ${params.day} (expected yyyy-mm-dd)`);
  }
  const ledger = openLedger(params.workspace, writerStore());
  const sessionId = `budget-reset-${Date.now()}`;
  try {
    ledger.startSession({
      sessionId,
      runtime: "unknown",
      binaryPath: "amc-budgets-reset",
      binarySha256: sha256Hex("amc-budgets-reset")
    });
    const id = ledger.appendEvidence({
      sessionId,
      runtime: "unknown",
      eventType: "audit",
      payload: JSON.stringify({
        auditType: "BUDGET_RESET",
        severity: "LOW",
        agentId: params.agentId,
        day: params.day
      }),
      payloadExt: "json",
      inline: true,
      meta: {
        auditType: "BUDGET_RESET",
        severity: "LOW",
        agentId: params.agentId,
        day: params.day,
        trustTier: "OBSERVED"
      }
    });
    ledger.sealSession(sessionId);
    return id;
  } finally {
    ledger.close();
  }
}
