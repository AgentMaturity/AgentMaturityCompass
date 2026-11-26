/**
 * HP-37 part B: the evidence bundle `amc.evolve-bundle/v1`, what travels from the evaluation workspace to the
 * deployment workspace. The deployment workspace does not hold the evaluation journal, the run results or the test
 * claim, so `amc evolve export` carries them: the signed receipt, the journal's record of every run the receipt names
 * (role, persona digest, results digest, retries), the journal's final stage and event hashes, the results files of
 * those runs, and the claim row. Export first runs the full reconciliation against its own ledger (`verifyEvolveReceipt`:
 * chain, row signatures, results checked against the evaluator's signed rows) and refuses on any problem; then it signs
 * the bundle with the same evaluator key that signed the receipt.
 *
 * On the deployment side `reconcileBundle` runs the same reconciliation (`reconcileReceipt`) against the bundle. Limit:
 * the bundle is a projection signed as a whole by the evaluator key, not the evaluation ledger's rows each with their
 * own signatures, so the deployment side cannot re-check the journal chain or re-run the results check against the
 * evaluator's rows; it trusts the evaluator key for those, which is why that key must be pinned by an owner first.
 */
import { verifyLedgerForIssuance } from "../ledger/issuanceVerification.js";
import { existsSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { getSigningKey, getSigningPublicKeyPem, signHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import type { EvalResults } from "../eval/suiteRunner.js";
import { readFileBounded } from "../utils/boundedRead.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { receiptSignedBy, type EvolveReceipt } from "./evolveReceipt.js";
import { readJournal, readRunJson, type JournalRun } from "./evolveRuns.js";
import { claimRow } from "./evolveSpent.js";
import { evaluatorKeyFingerprint } from "./evolveTrust.js";
import { LOOP_ID, receiptRuns, reconcileReceipt, verifyEvolveReceipt } from "./evolveVerify.js";

const BUNDLE_SCHEMA = "amc.evolve-bundle/v1";
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;

const journalRunShape = z.strictObject({ label: z.string(), persona: z.string(), tasks: z.array(z.string()).nullable(), resultsSha256: z.string(), retries: z.number() });
const bundleShape = z.strictObject({
  schema: z.literal(BUNDLE_SCHEMA),
  loopId: z.string().regex(LOOP_ID),
  receipt: z.record(z.string(), z.unknown()),
  journal: z.strictObject({ sessionId: z.string(), sealed: z.boolean(), eventHashes: z.array(z.string()), runs: z.array(z.tuple([z.string(), journalRunShape])), final: z.unknown() }),
  results: z.array(z.tuple([z.string(), z.string()])),
  claim: z.strictObject({ meta: z.record(z.string(), z.unknown()), sessionId: z.string() }).nullable(),
  signature: z.strictObject({ digestSha256: z.string(), signature: z.string(), publicKeyPem: z.string() })
});

export interface EvolveBundle {
  readonly schema: typeof BUNDLE_SCHEMA;
  readonly loopId: string;
  readonly receipt: EvolveReceipt;
  readonly journal: { readonly sessionId: string; readonly sealed: boolean; readonly eventHashes: readonly string[]; readonly runs: ReadonlyArray<readonly [string, JournalRun]>; readonly final: unknown };
  readonly results: ReadonlyArray<readonly [string, string]>;
  readonly claim: { readonly meta: Record<string, unknown>; readonly sessionId: string } | null;
  /** `publicKeyPem` is informational: verification uses only the keys this workspace pinned. */
  readonly signature: { readonly digestSha256: string; readonly signature: string; readonly publicKeyPem: string };
}

/**
 * The digest the evaluator signs: domain-separated by the bundle schema, so a signature the same key made over any other
 * canonical document (a receipt, a config file) is never a bundle signature. Receipts keep part A's undecorated digest:
 * changing it would invalidate receipts already written (docs/AGENT_EVOLUTION.md, limits).
 */
const bundleDigest = (body: Omit<EvolveBundle, "signature">): string => sha256Hex(`${BUNDLE_SCHEMA}\n${canonicalize(body)}`);

const isLink = (file: string): boolean => { try { return lstatSync(file).isSymbolicLink(); } catch { return false; } };


/** Writes the signed bundle of a loop whose receipt reconciles with this workspace's evidence, and the evaluator's public key beside it. */
export function exportBundle(workspace: string, loopId: string, out?: string): { path: string; keyPath: string; personaPath: string | null; fingerprint: string; receipt: EvolveReceipt } {
  const { receipt, problems } = verifyEvolveReceipt(workspace, loopId);
  if (problems.length > 0) throw new Error(`the receipt of loop ${loopId} does not match its evidence, so it is not exported: ${problems.join("; ")}`);
  // M2-5: the importer reads the bundle's runs as checked at export (reconcileBundle), so export needs the whole
  // evaluator ledger to pass a fresh verdict under the operator's trust context, not only the loop's own session.
  const ledger = verifyLedgerForIssuance(workspace);
  if (!ledger.ok) throw new Error(`the evidence ledger is not clean enough to rely on, so loop ${loopId} is not exported: ${ledger.errors.slice(0, 5).join("; ")}`);
  const journal = readJournal(workspace, loopId);
  const refs = [...new Map(receiptRuns(receipt).map((ref) => [ref.runId, ref])).values()];
  const body: Omit<EvolveBundle, "signature"> = { schema: BUNDLE_SCHEMA, loopId, receipt,
    journal: { sessionId: journal.sessionId, sealed: journal.sealed, eventHashes: [...journal.eventHashes], runs: refs.map((ref) => [ref.runId, journal.runs.get(ref.runId)!] as const), final: journal.final },
    results: refs.map((ref) => [ref.runId, readRunJson(workspace, loopId, ref)] as const),
    claim: receipt.testClaim === null ? null : claimRow(workspace, receipt.testClaim.claimDigest) };
  const digestSha256 = bundleDigest(body);
  const publicKeyPem = getSigningPublicKeyPem(workspace, "config-signature");
  const bundle: EvolveBundle = { ...body, signature: { digestSha256, signature: signHexDigest(digestSha256, getSigningKey(workspace, "config-signature")), publicKeyPem } };
  const path = resolve(out ?? join(workspace, ".amc", "evolve", loopId, "bundle.json"));
  const keyPath = `${path}.evaluator-key.pem`;
  // The persona exactly as measured, for `amc evolve propose --persona` and for a person to read first.
  const personaPath = receipt.candidate === null ? null : `${path}.persona.txt`;
  const files: Array<[string, string, number]> = [[path, `${JSON.stringify(bundle, null, 2)}\n`, 0o600],
    [keyPath, publicKeyPem.endsWith("\n") ? publicKeyPem : `${publicKeyPem}\n`, 0o644], ...(personaPath === null ? [] : [[personaPath, receipt.candidate!.persona, 0o600] as [string, string, number]])];
  const taken = files.find(([file]) => existsSync(file) || isLink(file));
  if (taken !== undefined) throw new Error(`${taken[0]} already exists; export never overwrites a file, so choose another --out`);
  mkdirSync(dirname(path), { recursive: true });
  for (const [file, text, mode] of files) writeFileSync(file, text, { flag: "wx", mode });
  return { path, keyPath, personaPath, fingerprint: evaluatorKeyFingerprint(publicKeyPem), receipt };
}

/** One bounded read of a bundle file and a check of its shape; nothing in it is trusted yet. */
export function readBundle(path: string): EvolveBundle {
  let text: string;
  try { text = readFileBounded(resolve(path), MAX_BUNDLE_BYTES).toString("utf8"); }
  catch (error) { throw new Error(`the evidence bundle must be a plain file (not a link) of at most 64 MiB (${error instanceof Error ? error.message : String(error)})`); }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("the evidence bundle is not JSON; export it with amc evolve export <loop>"); }
  const parsed = bundleShape.safeParse(raw);
  if (!parsed.success) throw new Error(`the evidence bundle is not an ${BUNDLE_SCHEMA} file (${parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")})`);
  return parsed.data as unknown as EvolveBundle;
}

/** Whether one of these pinned keys signed both the bundle and its receipt. The key the bundle carries is never consulted. */
export function bundleSignedBy(bundle: EvolveBundle, pinnedKeys: readonly string[]): boolean {
  const { signature, ...body } = bundle;
  const digest = bundleDigest(body);
  return pinnedKeys.length > 0 && digest === signature.digestSha256 && verifyHexDigestAny(digest, signature.signature, [...pinnedKeys])
    && receiptSignedBy(bundle.receipt, pinnedKeys);
}

/** The reconciliation `verifyEvolveReceipt` does, against the bundle's evidence. Call after `bundleSignedBy`. */
export function reconcileBundle(bundle: EvolveBundle): string[] {
  const texts = new Map(bundle.results);
  return reconcileReceipt(bundle.receipt, bundle.loopId, {
    journal: { sessionId: bundle.journal.sessionId, sealed: bundle.journal.sealed, eventHashes: new Set(bundle.journal.eventHashes), runs: new Map(bundle.journal.runs), final: bundle.journal.final },
    run: (ref) => {
      const json = texts.get(ref.runId);
      if (json === undefined) throw new Error("the bundle does not carry this run's results");
      if (sha256Hex(json) !== ref.resultsSha256) throw new Error("its results in the bundle differ from the recorded digest");
      // Checked against the evaluator's signed rows at export; the bundle signature carries that check here.
      return { ...ref, results: JSON.parse(json) as EvalResults, verified: true };
    },
    claim: (digest) => bundle.claim !== null && bundle.claim.meta.claimDigest === digest ? bundle.claim : null
  });
}
