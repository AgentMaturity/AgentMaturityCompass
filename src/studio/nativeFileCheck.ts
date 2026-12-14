import canonicalize from "canonicalize";
import { normalizeArguments } from "../actions/normalizeArguments.js";
import { projectNativeValidation } from "../agent/nativeValidationProjection.js";
import { ed25519Signer, signDsse } from "../attest/dsse.js";
import { FILE_INPUT, fileDigest, fileProof, fileReview, fileRules, fileSnapshot, verifyFileProof } from "../attest/fileCheck.js";
import { openFileChecker } from "../attest/replyChecker.js";
import { checkKeys, recorderScope } from "../attest/replyLedger.js";
import { getSigningKey } from "../crypto/keys.js";
import { readVerifiedSessionSlice } from "../evidence/sessionExport.js";
import { sessionJournal } from "../execution/executionStatus.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { readEventPayload } from "../session/eventPayload.js";
import { resolveNativeValidationSelection } from "../setup/nativeValidationConfig.js";
import { fileCheckArguments, fileExpectation } from "../tools/builtin/fileAcceptance.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import type { QueueHead } from "./taskQueueStore.js";

const invalid = (): never => { throw new Error("The signed file evidence is unavailable or changed."); };

function observedFiles(workspace: string, stored: readonly EvidenceEvent[], configSha256: string) {
  const validation = projectNativeValidation(workspace, stored);
  const events = stored.map(row => evidenceWithOpenedMetadata(workspace, row));
  if (events.filter(row => row.event_type === "turn/start").length !== 1) return invalid();
  if (!["passed", "failed"].includes(validation.status) || validation.configSha256 !== configSha256) return invalid();
  const starts = new Map<string, Record<string, unknown>>();
  const results = new Map<string, Record<string, unknown>>();
  let text = "";
  for (const event of events) {
    const meta = JSON.parse(event.meta_json) as Record<string, unknown>;
    if (event.event_type === "assistant/block" && meta.blockKind === "text") {
      const read = readEventPayload(workspace, event, { maxBytes: 65_536 });
      if (read.status !== "ok" || sha256Hex(read.bytes) !== event.payload_sha256) return invalid();
      text += read.bytes.toString("utf8");
      if (Buffer.byteLength(text) > 65_536) return invalid();
    }
    if (event.event_type !== "audit" || meta.kind !== "native-validation" || meta.turn !== validation.turn ||
        meta.configSha256 !== configSha256 || typeof meta.callId !== "string") continue;
    if (meta.phase === "check-start") {
      if (starts.has(meta.callId)) return invalid();
      starts.set(meta.callId, meta);
    }
    if (meta.phase === "check-result") results.set(event.id, meta);
  }
  const checks = validation.checks.map(check => {
    const start = check.callId && starts.get(check.callId);
    const end = check.outputEventId && results.get(check.outputEventId);
    if (!start || !end || start.toolName !== "fs.read" || start.checkId !== check.id || end.checkId !== check.id ||
        end.callId !== start.callId) return invalid();
    return { callId: start.callId, checkId: start.checkId, expectedSha256: start.expectedSha256, argumentsSha256: start.argumentsSha256,
      observedSha256: end.observedSha256 ?? null, completed: end.toolOutcome === "OK" && end.timedOut === false };
  });
  return { text, checks };
}

/** Reserve before dispatch. One attempt only. Recovery cannot commission a checker after seeing an answer. */
export async function reserveFiles(workspace: string, trust: TrustContext, validationConfig: string | undefined, head: QueueHead) {
  const { input } = head.admission;
  const selection = input.validation;
  if (!selection || head.attempt !== 1 || head.sessionId) return null;
  const { configSha256 } = selection;
  const plan = resolveNativeValidationSelection({ validationConfig, validationConfigSha256: configSha256, validate: selection.checkIds });
  if (!plan) return invalid();
  const entries = plan.checks.map(check => {
    const file = fileExpectation(check.command);
    if (!file) return null;
    const args = fileCheckArguments(file.path);
    const normal = normalizeArguments(null, "READ_ONLY", args);
    if (!normal.ok) return invalid();
    return { checkId: check.id, expectedSha256: file.expected, argumentsSha256: sha256Hex(JSON.stringify(args)),
      agentId: input.agentId, argumentsDigest: normal.argumentsDigest };
  });
  if (entries.includes(null)) return null;
  const rules = fileRules.parse(entries);
  const scope = recorderScope(workspace, trust, fileReview(head.taskId, head.acceptedId, head.claimId, selection), fileDigest(rules));
  const { close, submit, setup } = await openFileChecker(scope);
  try { checkKeys(workspace, setup); } catch (error) { close(); throw error; }

  async function finish(current: QueueHead, operator: TrustContext) {
    const sessionId = current.sessionId;
    if (!sessionId || !current.verifier || current.claimId !== head.claimId || fileDigest(current.verifier) !== fileDigest(setup)) return invalid();
    checkKeys(workspace, setup);
    const { rows, descriptor } = readVerifiedSessionSlice({ workspace, sessionId, trust: operator, expectedMonitorFingerprint: setup.monitorFingerprint });
    if (descriptor.agentId !== input.agentId || descriptor.startedTs < setup.issuedAt) return invalid();
    const { text, checks } = observedFiles(workspace, rows, configSha256);
    const receipts = sessionJournal(workspace, sessionId, operator);
    const run = fileSnapshot.parse({ schema: "amc.file-observations/v1", reservation: fileDigest(setup), sessionSha256: sha256Hex(sessionId),
      sessionRoot: descriptor.sessionMerkleRoot, sealEventHash: descriptor.closeEventHash,
      startedAt: descriptor.startedTs, endedAt: descriptor.endedTs, textDigest: sha256Hex(text), checks,
      receipts: receipts.actions, rechecked: receipts.recheckFailures.length === 0 && receipts.actions.length === receipts.states.length });
    const signer = ed25519Signer(getSigningKey(workspace, "artifact-seal"));
    if (signer.keyid !== setup.artifactFingerprint) return invalid();
    const envelope = signDsse(FILE_INPUT, Buffer.from(canonicalize(run)!), signer);
    const proof = fileProof.parse(await submit({ publicKeyPem: signer.publicKeyPem, envelope, rules, text }));
    const verdict = verifyFileProof(setup, proof, sessionId, Date.now());
    if (verdict.runDigest !== fileDigest(run) || verdict.textDigest !== run.textDigest || verdict.recordedAt < run.endedAt) return invalid();
    return { proof, verdict };
  }
  return { setup, close, finish };
}
export type FileChecker = NonNullable<Awaited<ReturnType<typeof reserveFiles>>>;
