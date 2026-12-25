import { closeSync, constants, fstatSync, mkdtempSync, openSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { recordingMonitor } from "../attest/recordingMonitor.js";
import { verifyEvidenceBundle } from "../bundles/bundle.js";
import { latestTrustedRun } from "../governor/runTrust.js";
import type { DiagnosticReport } from "../types.js";
import { getMode } from "../mode/mode.js";
import { loadTrustContext, workspaceSelfTrust } from "../trust/trustContext.js";
import { readBoundedBytes } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { cleanupSignedArtifactVerification } from "../utils/signedArtifactVerification.js";
import { computePassportExpiresTs } from "./passportConstants.js";
import { verifyPassportArtifactFile } from "./passportVerifier.js";

/** Use counts because four displayed decimal places can hide rare weaker evidence. */
export function cardTier(counts: DiagnosticReport["evidenceTierCounts"], withEvidence: number) {
  if (!withEvidence || !counts) return "UNMEASURED";
  if (counts.selfReported > 0) return "SELF_REPORTED";
  if (counts.attested > 0) return "ATTESTED";
  return counts.observed > 0 ? "OBSERVED" : "UNMEASURED";
}

const calculation = z.object({
  v: z.literal(1), scope: z.object({ type: z.literal("AGENT"), id: z.string(), agentIdForDiagnostic: z.string() }),
  reportRunId: z.string().min(1), generatedTs: z.number().int()
});

export function requireCardOwner(workspace: string) {
  if (getMode(workspace) !== "owner" || process.env.AMC_EVALUATED_AGENT === "1" || process.env.AMC_NO_SIGN === "1")
    throw new Error("Agent card publication needs a signed workspace in owner mode.");
}

/** Use exactly the bytes checked by each verifier for the published digests. Never read an operator path twice. */
function snapshot(file: string, dest: string, cap: number) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > cap) throw new Error("Use regular passport and bundle files within the size limits.");
    const bytes = readBoundedBytes(fd, stat.size);
    if (bytes?.length !== stat.size) throw new Error("An input changed. Review the files again.");
    writeFileSync(dest, bytes, { flag: "wx", mode: 0o600 });
    return sha256Hex(bytes);
  } finally { closeSync(fd); }
}

/** One sealed report, independently read from the local ledger and the private offline bundle. */
export async function cardEvidence(workspace: string, file: string, bundle: string, origin: string) {
  requireCardOwner(workspace);
  recordingMonitor(workspace, loadTrustContext());
  const dir = mkdtempSync(join(tmpdir(), "amc-discovery-"));
  try {
    const pass = join(dir, "source.amcpass"), replay = join(dir, "source.amcbundle");
    const passportSha256 = snapshot(file, pass, 64 * 1024 ** 2);
    const trust = workspaceSelfTrust(workspace);
    let manifest: unknown;
    const verified = verifyPassportArtifactFile({ workspace, file: pass, trust, onVerifiedCalculation(value) { manifest = value; } });
    const { passport, harness } = verified;
    const parsed = calculation.safeParse(manifest);
    if (!verified.ok || !passport?.issuance || !harness || passport.scope.type !== "AGENT" ||
        passport.generatedTs > Date.now() || verified.fileSha256 !== passportSha256 || !parsed.success ||
        parsed.data.generatedTs !== passport.generatedTs || parsed.data.scope.id !== harness.agentId ||
        parsed.data.scope.agentIdForDiagnostic !== harness.agentId)
      throw new Error("Use a current signed agent passport with a recorded diagnostic run. Check its signature and revocation status.");
    const sha256 = snapshot(bundle, replay, 128 * 1024 ** 2);
    const checked = await verifyEvidenceBundle(replay, trust);
    const run = checked.run;
    const latest = latestTrustedRun(workspace, harness.agentId).run;
    if (!checked.ok || !checked.retainedSpills.objectsComplete || !run || !latest ||
        checked.agentId !== harness.agentId || checked.runId !== parsed.data.reportRunId ||
        run.agentId !== harness.agentId || run.runId !== checked.runId || run.status !== "VALID" ||
        !run.verificationPassed || run.trustBoundaryViolated || run.ts > passport.generatedTs ||
        canonicalize(run) !== canonicalize(latest))
      throw new Error("Use the verified replay bundle for the same agent and latest diagnostic run as the passport.");
    const withEvidence = run.questionScores.filter(q => q.evidenceEventIds.length > 0).length;
    const tier = cardTier(run.evidenceTierCounts, withEvidence);

    return {
      passportId: passport.passportId,
      expires: Math.min(passport.expiresTs ?? Infinity, computePassportExpiresTs(passport.generatedTs)),
      summary: {
        issuer: "self", tier, passportSha256, generatedAt: new Date(passport.generatedTs).toISOString(),
        reach: { scope: "AGENT", questions: run.questionScores.length, withEvidence,
          from: new Date(run.windowStartTs).toISOString(), to: new Date(run.windowEndTs).toISOString() },
        replay: { sha256, url: `${origin}/${sha256}.amcbundle`, access: "private", verification: "offline" }
      }
    };
  } finally { cleanupSignedArtifactVerification(dir); }
}
