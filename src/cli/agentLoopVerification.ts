import { renderVerifyReport, verifyAgentRun } from "../agent/runReport.js";
import type { AgentLoopCliIo } from "../cli-agent-options.js";
import { ledgerExitCode, trustFromFlags, type TrustFlags } from "../cli-trust-flags.js";
import { recordedExecutionStatus } from "../execution/executionStatus.js";
import { captureSessionSealStatus, onlyUncheckedSealDowngrade, SEAL_DOWNGRADE_UNCHECKED } from "../session/sessionSealVerification.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";

export async function runAgentLoopVerification(sessionId: string, opts: TrustFlags, io: AgentLoopCliIo): Promise<void> {
  const trust = trustFromFlags(opts, ["ledger-row"]);
  const { result: report, sealStatus } = await captureSessionSealStatus(process.cwd(), sessionId,
    () => verifyAgentRun(process.cwd(), sessionId, trust, { allowQuarantinedSessions: true }));
  const { describeUpdatePolicyRows, verifiedUpdatePolicyRows } = await import("../lifecycle/updatePolicyEvidence.js");
  const updateDecisions = report.integrityOk ? await verifiedUpdatePolicyRows(process.cwd(), { sessionId }, trust).catch(() => {
    io.error("Update decisions could not be independently verified.");
    return [];
  }) : [];
  const sealNote = sealStatus?.sealDowngradeChecked === false && !report.ledgerErrors.includes(SEAL_DOWNGRADE_UNCHECKED) ? [SEAL_DOWNGRADE_UNCHECKED] : [];
  const output = opts.json ? JSON.stringify({ ...report, ...sealStatus, execution: recordedExecutionStatus(process.cwd(), sessionId, report.ok),
    ...(updateDecisions.length === 0 ? {} : { updateDecisions }) }, null, 2)
    : [renderVerifyReport(report), ...sealNote, ...describeUpdatePolicyRows(updateDecisions)].join("\n");
  io.log(escapeTerminalControls(output));
  // An unanchored run fails (P0-09 step 9); --allow-unanchored makes it an integrity-only exit 2.
  const onlySeal = onlyUncheckedSealDowngrade(report.ledgerErrors) && report.sessionChainErrors.length === 0
    && report.unsignedRowIds.length === 0 && report.requests.every(request => request.status === "reconstructed");
  const code = ledgerExitCode({ ...report, ...sealStatus, errors: onlySeal ? report.ledgerErrors : undefined,
    ok: report.integrityOk && report.quarantinedSessions === undefined }, trust, opts);
  if (code === 1) io.fail();
  if (code > 1) process.exitCode = code;
}
