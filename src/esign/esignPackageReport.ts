import { realpathSync } from "node:fs";
import { checkPackageSignatures, esignInUse, esignReport, type EsignReport } from "./esignVerify.js";

/**
 * The signatures section printed beside a validation package (`amc audit binder validation verify --against <workspace>`).
 * The signed package and binder never change; the signatures live in the workspace ledger. Null when the workspace has
 * no esign policy, floor selector or signature, so that command's output is unchanged.
 */
export function packageEsignReport(directory: string, body: { agentId: string; type: string; packageDigestSha256: string; binderSha256: string;
  workspaceSignerId: string }): (EsignReport & { lines: string[] }) | null {
  const workspace = realpathSync(directory);
  if (!esignInUse(workspace)) return null;
  const report = esignReport([checkPackageSignatures(workspace, body)]);
  const record = report.records[0]!;
  const lines = [
    `Electronic signatures over this package: ${record.status}`,
    ...record.signatures.flatMap(signature => [`  ${signature.manifestation}`, ...(signature.reasons.length ? [`  invalid: ${signature.reasons.join(", ")}`] : [])]),
    ...(record.status === "missing" ? ["  A signature is required by the esign policy and none is valid (esign-required-missing)."] : []),
    ...report.notices
  ];
  return { ...report, lines };
}
