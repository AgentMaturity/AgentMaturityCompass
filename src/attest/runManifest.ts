import jcs from "canonicalize";
import { getSigningKey, getSigningPublicKeyPem } from "../crypto/keys.js";
import { exportSessionBundle } from "../evidence/sessionExport.js";
import type { HarnessRecord } from "../harness/harnessRecord.js";
import { harnessRowsOf } from "../harness/harnessRows.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { issuanceChecks, verifyLedgerForIssuance } from "../ledger/issuanceVerification.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { ed25519Signer, signDsse } from "./dsse.js";
import { MANIFEST_PAYLOAD, runCheckCode, runManifestSchema, verifyRunManifest, type RunManifest } from "./runManifestVerification.js";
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
      compiled: compiled && !("unreadable" in compiled) ? hash(compiled.policyDigest) : compiled,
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

/** Projection alone grants no authority. Issuance below always verifies the ledger and sealed session first. */
function describeRecordedRun(rows: readonly EvidenceEvent[], agentId: string, monitor: string, studio?: StudioManifestContext) {
  const opened = rows[0];
  if (opened?.event_type !== "session/open") throw new Error("Missing session opening.");
  const opening = object(JSON.parse(opened.meta_json));
  if (opening.agentId !== agentId || (studio && studio.agentId !== agentId)) throw new Error("The run belongs to another agent.");
  const prompts = new Map<string, string>();
  const harnesses: Harness[] = [], requests = [], replies: string[] = [];
  let sources: Meta[] = [];
  const records = new Map(harnessRowsOf(rows).map(row => [row.eventId, row]));
  for (const row of rows) {
    if (row.event_type === "system/prompt") prompts.set(row.id, row.payload_sha256);
    if (row.event_type === "assistant/block") replies.push(row.payload_sha256);
    if (row.event_type !== "audit" && row.event_type !== "request/header") continue;
    const meta = object(JSON.parse(row.meta_json));
    if (row.event_type === "audit") {
      if (meta.auditType === "NATIVE_COMPOSITION_PROVENANCE" && meta.phase === "compose") {
        sources = Array.isArray(meta.sources) ? meta.sources.map(object) : [];
      }
      if (meta.auditType !== "HARNESS_RECORD") continue;
      const found = records.get(row.id);
      if (!found?.record || found.problem || !found.harnessDigest || !found.workspaceDigest || found.record.agentId !== agentId)
        throw new Error("The recorded harness could not be reconstructed.");
      harnesses.push(describeHarness(found.record, found.harnessDigest, found.workspaceDigest, sources));
      continue;
    }
    const harness = harnesses.at(-1);
    const systemPromptSha256 = prompts.get(String(meta.systemPromptEventId));
    if (!harness || !systemPromptSha256 || !hash(meta.requestDigest)) throw new Error("The model request lacks verifiable inputs.");
    if ((studio?.expectedModel && meta.model !== studio.expectedModel) ||
        (studio?.expectedProvider && meta.providerId !== studio.expectedProvider)) throw new Error("The recorded model differs from the task.");
    requests.push({ ...route({ providerId: meta.providerId, model: meta.model }), ...settings(object(meta.params)),
      harnessDigest: harness.digest, systemPromptSha256, toolSchemaSha256: hash(meta.toolSchemaSha256), requestSha256: meta.requestDigest });
  }
  if (studio?.trial && (requests.length !== 1 || harnesses.length !== 1 || harnesses[0]?.tools?.length !== 0))
    throw new Error("This task was not a single tool-free request.");
  return { identity: openingIdentity(agentId, opening, monitor, studio), harnesses, requests, replies, trial: studio?.trial ?? null };
}

/** Use the operator's existing monitor pins and issuance checks. The artifact key signs a projection, never raw content. */
export function exportRunManifest(workspace: string, sessionId: string, trust: TrustContext, options: {
  expectedMonitor?: string;
  studio?: { principalId: string; agentId: string; trial: NonNullable<RunManifest["trial"]>; provider: string; model: string | null };
} = {}) {
  if (process.env.AMC_NO_SIGN === "1" || resolveSessionStoreBackend(workspace) !== "sqlite")
    throw new Error("A signed SQLite ledger is required.");
  const verdict = verifyLedgerForIssuance(workspace, { trust, checks: issuanceChecks(workspace) });
  const monitor = verdict.trustRoot.monitorFingerprint;
  if (!verdict.ok || !verdict.trustRoot.anchored || !monitor || (options.expectedMonitor && monitor !== options.expectedMonitor))
    throw new Error("The ledger must verify against the operator's trusted monitor before export.");
  const { descriptor, rows } = exportSessionBundle({ workspace, sessionId, trust, expectedMonitorFingerprint: monitor });
  const studio = options.studio;
  const projected = describeRecordedRun(rows.map(row => evidenceWithOpenedMetadata(workspace, row as EvidenceEvent)),
    descriptor.agentId, monitor, studio && {
      trigger: runTrigger(monitor, "studio", "LOCAL_USER", studio.principalId),
      agentId: studio.agentId, trial: studio.trial, expectedProvider: studio.provider,
      ...(studio.model ? { expectedModel: studio.model } : {})
    });
  const body = runManifestSchema.parse({
    schema: "amc.run-manifest/v1", sessionSha256: sha256Hex(sessionId), monitorFingerprint: monitor,
    sealEventHash: descriptor.closeEventHash, sessionRoot: descriptor.sessionMerkleRoot,
    startedAt: descriptor.startedTs, endedAt: descriptor.endedTs, eventCount: descriptor.eventCount, ...projected
  });
  const signer = ed25519Signer(getSigningKey(workspace, "artifact-seal"));
  const keyFingerprint = sha256Hex(getSigningPublicKeyPem(workspace, "artifact-seal"));
  if (keyFingerprint !== signer.keyid) throw new Error("The signing keys do not match.");
  const envelope = signDsse(MANIFEST_PAYLOAD, Buffer.from(jcs(body)!), signer);
  const manifest = { kind: "amc.signed-run/v1", publicKeyPem: signer.publicKeyPem, envelope };
  verifyRunManifest(manifest, keyFingerprint);
  return { manifest, keyFingerprint, runCode: runCheckCode(keyFingerprint, envelope.payload) };
}
