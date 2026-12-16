import jcs from "canonicalize";
import { getSigningKey, getSigningPublicKeyPem } from "../crypto/keys.js";
import { assertKeyUsableNow, getPurposeKeyHistory } from "../keys/signingKeys.js";
import { fileSchema } from "./runManifestSchema.js";
import { readVerifiedSessionSlice } from "../evidence/sessionExport.js";
import type { HarnessRecord } from "../harness/harnessRecord.js";
import { harnessRowsOf } from "../harness/harnessRows.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { issuanceChecks, verifyLedgerForIssuance } from "../ledger/issuanceVerification.js";
import { parseToolSchemas } from "../llm/request/requestSources.js";
import { readEventPayload } from "../session/eventPayload.js";
import { parseRequestHeaderMeta, type RequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { ed25519Signer, signDsse } from "./dsse.js";
import { MANIFEST_PAYLOAD, runCheckCode, runManifestSchema, verifyReplyCheck, verifyRunManifest, type RunManifest } from "./runManifestVerification.js";
import { digest, hash, label, object, openingIdentity, route, runTrigger, type Meta, type StudioManifestContext } from "./runFacts.js";

type Harness = RunManifest["harnesses"][number];
/** Keep names and fingerprints only, including only tool names witnessed in that composition. */
function describeHarness(record: HarnessRecord, harnessDigest: string, workspaceDigest: string, sources: Meta[]): Harness {
  const { run, workspace } = record;
  if (!run) throw new Error("No recorded run in harness.");
  const offered = sources.find(source => source.kind === "tool" && source.id === "offered-tools");
  const tools = run.offeredTools && offered?.digest === run.offeredTools
    ? sources.filter(source => source.kind === "tool" && source !== offered)
      .map(source => ({ name: label(source.id), sha256: String(source.digest) })) : null;
  const servers = workspace.mcpServers, compiled = workspace.compiledPolicy, floor = workspace.managedFloor;
  return {
    digest: harnessDigest, workspaceDigest, model: route(run.model), fallbackRoutes: run.fallbackRoutes.map(route),
    promptCompositionSha256: run.systemPrompt, providerSettingsSha256: run.providerParams,
    runSettingsSha256: digest(run.settings), tools, offeredToolsSha256: run.offeredTools,
    mcpServers: Array.isArray(servers) ? servers.map(server => ({
      id: label(server.id), scope: label(server.scope), sha256: server.sha256, pinState: server.pinState ?? "not-recorded"
    })) : servers,
    policy: {
      actions: workspace.actionPolicy, approvals: workspace.approvalPolicy, budgets: workspace.budgets, tools: workspace.toolsConfig,
      compiled: compiled && !("unreadable" in compiled) ? hash(compiled.policyDigest.replace(/^sha256:/, "")) : compiled,
      floor: "unreadable" in floor ? floor : floor.rulesSha256, execution: hash(run.loopSettings)
    }
  };
}

function settings(params: Meta) {
  const effort = params.reasoning_effort ?? object(params.reasoning).effort ?? params.effort;
  const max = params.max_tokens ?? params.max_output_tokens ?? params.max_completion_tokens;
  return {
    settingsSha256: digest(["amc/request-settings/v1", params]),
    reasoningEffort: typeof effort !== "string" ? null :
      ["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(effort) ? effort : "other",
    maxTokens: typeof max === "number" && Number.isSafeInteger(max) && max > 0 ? max : null
  };
}

/** Schema bytes can expire under retention. Preserve their commitment, never substitute a startup tool list. */
function offeredTools(workspace: string, schemas: ReadonlyMap<string, EvidenceEvent>, meta: RequestHeaderMeta) {
  if (meta.toolSchemaEventId === null) return [];
  const row = schemas.get(meta.toolSchemaEventId);
  if (!row || row.payload_sha256 !== meta.toolSchemaSha256) throw new Error("The tool schema commitment does not match.");
  const result = readEventPayload(workspace, row, { maxBytes: 4_000_000 });
  if (result.status === "missing" || result.status === "pruned") return null;
  if (result.status !== "ok" || sha256Hex(result.bytes) !== row.payload_sha256) throw new Error("Invalid tool schema payload.");
  const schema = parseToolSchemas(result.bytes);
  if (!schema) throw new Error("Invalid tool schema.");
  return schema.map(tool => ({ name: label(tool.name), sha256: digest(tool) }));
}

/** Projection alone grants no authority. Issuance below always verifies the ledger and sealed session first. */
/** A thinking block is not a reply. Several text blocks need a separate whole-text proof. */
export function replyTextBlockOf(kinds: readonly unknown[]): number | undefined {
  const text = kinds.indexOf("text");
  if (text >= 0 && text === kinds.lastIndexOf("text") && kinds.every(kind => kind === "text" || kind === "thinking"))
    return text;
  return;
}

function describeRecordedRun(workspace: string, rows: readonly EvidenceEvent[], agentId: string, monitor: string, studio?: StudioManifestContext) {
  const opened = rows[0];
  if (opened?.event_type !== "session/open") throw new Error("Missing session opening.");
  const opening = object(JSON.parse(opened.meta_json));
  if (opening.agentId !== agentId || (studio && studio.agentId !== agentId)) throw new Error("The run belongs to another agent.");
  const prompts = new Map<string, string>(), schemas = new Map<string, EvidenceEvent>();
  const endings = rows.filter(row => row.event_type === "turn/end").map(row => readTurnEndMeta(row.meta_json)?.reason ?? "unknown");
  const harnesses: Harness[] = [], requests = [], replies: string[] = [];
  let trial = studio?.trial ?? null;
  if (trial?.replyTextBlock !== undefined) throw new Error("The reply position must come from the signed session.");
  const blockKinds: unknown[] = [];
  let sources: Meta[] = [];
  const records = new Map(harnessRowsOf(rows).map(row => [row.eventId, row]));
  for (const row of rows) {
    if (row.event_type === "request/tools") schemas.set(row.id, row);
    if (row.event_type === "system/prompt") prompts.set(row.id, row.payload_sha256);
    if (row.event_type === "assistant/block") {
      replies.push(row.payload_sha256);
      // Practice scores bind the whole manifest and never offer a text file. Keep their original shape.
      if (trial && !trial.check && !studio?.practice) blockKinds.push(object(JSON.parse(row.meta_json)).blockKind);
    }
    if (row.event_type !== "audit" && row.event_type !== "request/header") continue;
    if (row.event_type === "audit") {
      const meta = object(JSON.parse(row.meta_json));
      if (meta.auditType === "NATIVE_COMPOSITION_PROVENANCE" && meta.phase === "compose") {
        sources = Array.isArray(meta.sources) ? meta.sources.map(object) : [];
      }
      if (meta.auditType !== "HARNESS_RECORD") continue;
      const found = records.get(row.id);
      if (!found?.record || found.problem || !found.harnessDigest || !found.workspaceDigest || found.record.agentId !== agentId)
        throw new Error("The recorded harness could not be reconstructed.");
      const compiled = found.record.workspace.compiledPolicy;
      if (studio?.trial?.approval && (!compiled || "unreadable" in compiled || compiled.planDigest !== studio.trial.approval.planDigest))
        throw new Error("The recorded harness did not use the reviewed plan.");
      harnesses.push(describeHarness(found.record, found.harnessDigest, found.workspaceDigest, sources));
      continue;
    }
    const meta = parseRequestHeaderMeta(row.meta_json);
    if (!meta) throw new Error("Invalid model request header.");
    const harness = harnesses.at(-1);
    const systemPromptSha256 = prompts.get(String(meta.systemPromptEventId));
    if (!harness || !systemPromptSha256 || !hash(meta.requestDigest)) throw new Error("The model request lacks verifiable inputs.");
    if ((studio?.expectedModel && meta.model !== studio.expectedModel) ||
        (studio?.expectedProvider && meta.providerId !== studio.expectedProvider)) throw new Error("The recorded model differs from the task.");
    requests.push({ ...route({ providerId: meta.providerId, model: meta.model }), ...settings(object(meta.params)),
      harnessDigest: harness.digest, offeredTools: offeredTools(workspace, schemas, meta), systemPromptSha256, toolSchemaSha256: hash(meta.toolSchemaSha256), requestSha256: meta.requestDigest });
  }
  if (studio?.trial && (schemas.size || rows.some(row => row.event_type === "tool/call")))
    throw new Error("This example included tools.");
  const replyTextBlock = replyTextBlockOf(blockKinds);
  if (trial && replyTextBlock !== undefined) trial = { ...trial, replyTextBlock };
  return { endings, identity: openingIdentity(agentId, opening, monitor, studio), harnesses, requests, replies, trial };
}

/** Before policy digest normalization, checked replies signed the same harness with a blank compiled field. */
function historicalProjection(current: RunManifest): RunManifest | undefined {
  const harness = current.harnesses[0];
  if (!current.trial?.check?.proof || current.trial.approval || current.harnesses.length !== 1 || !harness ||
      typeof harness.policy.compiled !== "string") return;
  return { ...current, harnesses: [{ ...harness, policy: { ...harness.policy, compiled: null } }] };
}

function matchesSavedResult(saved: RunManifest, current: RunManifest): boolean {
  if (jcs(saved) === jcs(current)) return true;
  const prior = historicalProjection(current);
  return !!prior && jcs(saved) === jcs(prior);
}

/** In older stores only the checker proof survived. It must authenticate the entire projection before re-signing. */
function checkedProjection(body: RunManifest, fingerprint: string) {
  if (!body.trial?.check?.proof) return body;
  try {
    verifyReplyCheck(body, fingerprint);
    return body;
  } catch (error) {
    const prior = historicalProjection(body);
    if (!prior) throw error;
    verifyReplyCheck(prior, fingerprint);
    return prior;
  }
}

/** Use the operator's existing monitor pins and issuance checks. The artifact key signs a projection, never raw content. */
export function exportRunManifest(workspace: string, sessionId: string, trust: TrustContext, options: {
  expectedMonitor?: string;
  recordedManifest?: unknown;
  studio?: { principalId: string; agentId: string; practice?: boolean; trial: NonNullable<RunManifest["trial"]>; provider: string; model: string | null };
} = {}) {
  if (process.env.AMC_NO_SIGN === "1" || resolveSessionStoreBackend(workspace) !== "sqlite")
    throw new Error("A signed SQLite ledger is required.");
  const verdict = verifyLedgerForIssuance(workspace, { trust, checks: issuanceChecks(workspace) });
  const monitor = verdict.trustRoot.monitorFingerprint;
  if (!verdict.ok || !verdict.trustRoot.anchored || !monitor || (options.expectedMonitor && monitor !== options.expectedMonitor))
    throw new Error("The ledger must verify against the operator's trusted monitor before export.");
  const { descriptor, rows } = readVerifiedSessionSlice({ workspace, sessionId, trust, expectedMonitorFingerprint: monitor });
  const studio = options.studio;
  const projected = describeRecordedRun(workspace, rows.map(row => evidenceWithOpenedMetadata(workspace, row as EvidenceEvent)),
    descriptor.agentId, monitor, studio && {
      trigger: runTrigger(monitor, "studio", "LOCAL_USER", studio.principalId),
      agentId: studio.agentId, trial: studio.trial, expectedProvider: studio.provider, practice: !!studio.practice,
      ...(studio.model ? { expectedModel: studio.model } : {})
    });
  const body = runManifestSchema.parse({
    schema: "amc.run-manifest/v2", sessionSha256: sha256Hex(sessionId), monitorFingerprint: monitor,
    sealEventHash: descriptor.closeEventHash, sessionRoot: descriptor.sessionMerkleRoot,
    startedAt: descriptor.startedTs, endedAt: descriptor.endedTs, eventCount: descriptor.eventCount, ...projected
  });
  // A checked reply is signed once. Reopening it after an ordinary signing-key rotation must
  // preserve the exact run code while still rechecking the entire local session and key status.
  if (options.recordedManifest !== undefined) {
    const manifest = fileSchema.parse(options.recordedManifest);
    const keyFingerprint = sha256Hex(manifest.publicKeyPem);
    if (!body.trial?.check?.proof || !getPurposeKeyHistory(workspace, "artifact-seal").includes(manifest.publicKeyPem) ||
        !matchesSavedResult(verifyRunManifest(manifest, keyFingerprint), body))
      throw new Error("The saved reply result and this signed session do not match.");
    assertKeyUsableNow(workspace, "artifact-seal", keyFingerprint, "file");
    return { manifest, keyFingerprint, runCode: runCheckCode(keyFingerprint, manifest.envelope.payload) };
  }
  const signer = ed25519Signer(getSigningKey(workspace, "artifact-seal"));
  const keyFingerprint = sha256Hex(getSigningPublicKeyPem(workspace, "artifact-seal"));
  if (keyFingerprint !== signer.keyid) throw new Error("The signing keys do not match.");
  const envelope = signDsse(MANIFEST_PAYLOAD, Buffer.from(jcs(checkedProjection(body, keyFingerprint))!), signer);
  const manifest = { kind: "amc.signed-run/v2", publicKeyPem: signer.publicKeyPem, envelope };
  verifyRunManifest(manifest, keyFingerprint);
  return { manifest, keyFingerprint, runCode: runCheckCode(keyFingerprint, envelope.payload) };
}
