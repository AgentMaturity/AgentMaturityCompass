import { renderVerifyReport, verifyAgentRun } from "../agent/runReport.js";
import type { AgentLoopCliIo } from "../cli-agent-options.js";
import { agentRunExitCode, HEAD_ANCHOR_UNAVAILABLE, SEAL_CHECK_UNAVAILABLE, sealCheckVerdict, sealVerificationNotes, trustFromFlags, type TrustFlags } from "../cli-trust-flags.js";
import { recordedExecutionStatus } from "../execution/executionStatus.js";
import { captureSessionSealStatus } from "../session/sessionSealVerification.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { vaultExists, vaultStatus } from "../vault/vault.js";

export async function runAgentLoopVerification(sessionId: string, opts: TrustFlags, io: AgentLoopCliIo): Promise<void> {
  const trust = trustFromFlags(opts, ["ledger-row"]);
  const { unlockSavedForReading } = await import("../vault/operatorContext.js");
  await unlockSavedForReading(process.cwd());
  const { result: report, sealStatus } = await captureSessionSealStatus(process.cwd(), sessionId,
    () => verifyAgentRun(process.cwd(), sessionId, trust, { allowQuarantinedSessions: true, reportSubjectErasures: true }));
  const { describeUpdatePolicyRows, verifiedUpdatePolicyRows } = await import("../lifecycle/updatePolicyEvidence.js");
  const updateDecisions = report.integrityOk ? await verifiedUpdatePolicyRows(process.cwd(), { sessionId }, trust).catch(() => {
    io.error("Update decisions could not be independently verified.");
    return [];
  }) : [];
  const seals = sealStatus ?? { legacySeals: 0, sealDowngradeChecked: false };
  const strict = sealCheckVerdict({ ...report, ...seals, ok: report.integrityOk }, opts);
  // An erasure headline already says the run is incomplete; otherwise the unavailable check withdraws the verified headline.
  const erasure = Boolean(report.erasedReferences?.length || report.restoredAfterErasure?.length);
  const rendered = strict.status ? { ...report, ok: false, prefixVerified: false, ...(erasure ? {} : { status: undefined }) } : report;
  const sealNote = [...sealVerificationNotes({ ...seals, headAnchor: report.headAnchor, checkpointNotes: report.checkpointNotes }),
    ...(strict.status === SEAL_CHECK_UNAVAILABLE ? ["Seal check unavailable."] : strict.status === HEAD_ANCHOR_UNAVAILABLE ? ["Head anchor unavailable."] : []),
    ...(!report.integrityOk && vaultExists(process.cwd()) && !vaultStatus(process.cwd()).unlocked
      ? ["The vault is locked, so encrypted payloads could not be checked: run `amc vault unlock` (or set AMC_VAULT_PASSPHRASE_FILE) and verify again."] : [])];
  const output = opts.json ? JSON.stringify({ ...report, ...seals, ...strict,
    ...(strict.status ? { prefixVerified: false } : {}), execution: recordedExecutionStatus(process.cwd(), sessionId, rendered.ok),
    ...(updateDecisions.length === 0 ? {} : { updateDecisions }) }, null, 2)
    : [renderVerifyReport(rendered), ...sealNote, ...describeUpdatePolicyRows(updateDecisions)].join("\n");
  io.log(escapeTerminalControls(output));
  // An unanchored run fails (P0-09 step 9); --allow-unanchored makes it an integrity-only exit 2.
  // One exit rule for quarantine, erasure, restored-after-erasure and the seal check (cli-trust-flags.ts).
  const code = agentRunExitCode({ ...report, ...seals }, trust, opts);
  if (code === 1) io.fail();
  if (code > 1) process.exitCode = code;
}
