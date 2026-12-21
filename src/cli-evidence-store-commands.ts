/**
 * CLI surface for the evidence stores: receipt delegation chains, and the
 * staged consolidation of the databases that sit outside evidence.sqlite.
 *
 * Its own module because cli.ts is at its ratchet floor — every command added
 * there has to displace something — and because these commands are about where
 * evidence lives rather than about any one product surface.
 */
import type { Command } from "commander";
import chalk from "chalk";
import { join, resolve } from "node:path";
import { retentionRunCliAsync, retentionStatusCli, retentionVerifyCli } from "./ops/retention/retentionCli.js";
import { LEDGER_UNANCHORED_MESSAGE, type VerifyResult } from "./ledger/ledgerVerification.js";
import { describeOpenSessions } from "./ledger/sessionLiveness.js";
import { isKeyRefused } from "./trust/signatureCheck.js";
import { describePayloadsNotEvaluated } from "./verify/payloadsNotEvaluated.js";
import { QUARANTINE_ROLLBACK_UNCHECKED } from "./session/sessionOrphanDisposition.js";
import type { SessionSealDowngradeStatus } from "./session/sessionSealVerification.js";
import { HEAD_ANCHOR_IDENTITY_CHANGED, HEAD_ANCHOR_REANCHOR_NEEDED, HEAD_ANCHOR_UNAVAILABLE, SEAL_CHECK_UNAVAILABLE, sealVerificationNotes } from "./cli-trust-flags.js";

export function registerRetentionCommands(retention: Command): void {
  retention
    .command("status")
    .description("Show retention/archive status")
    .requiredOption("--workspace <dir>", "owning workspace")
    .action(({ workspace }: { workspace: string }) => {
      console.log(JSON.stringify(retentionStatusCli(workspace), null, 2));
    });

  retention
    .command("run")
    .description("Run archival + payload prune lifecycle")
    .requiredOption("--workspace <dir>", "owning workspace")
    .option("--dry-run", "simulate without modifying data", false)
    .action(async (opts: { workspace: string; dryRun: boolean }) => {
      const result = await retentionRunCliAsync(opts.workspace, opts.dryRun);
      console.log(JSON.stringify(result, null, 2));
    });

  retention
    .command("verify")
    .description("Verify archive manifests/signatures and ledger continuity")
    .requiredOption("--workspace <dir>", "owning workspace")
    .action(async ({ workspace }: { workspace: string }) => {
      const result = await retentionVerifyCli(workspace);
      if (result.ok) {
        console.log(chalk.green(`Retention verification PASSED (${result.segmentCount} segments)`));
        return;
      }
      console.log(chalk.red("Retention verification FAILED"));
      for (const error of result.errors) {
        console.log(`- ${error}`);
      }
      process.exit(1);
    });
}

function guardLegacyStorePath(workspace: string): string {
  const path = resolve(workspace, ".amc", "guard_events.sqlite");
  const override = process.env.AMC_GUARD_EVENTS_DB_PATH;
  if (override && resolve(override) !== path) {
    throw new Error("AMC_GUARD_EVENTS_DB_PATH differs from the owning workspace's legacy guard store; reconcile the copies before continuing");
  }
  return path;
}

export function registerEvidenceStoreCommands(program: Command): void {
  program
    .command("receipts-chain")
    .description("Show full delegation chain for a receipt")
    .argument("<receiptId>", "receipt ID to trace")
    .action(async (receiptId: string) => {
      const { verifyDelegationChain, renderDelegationChainMarkdown } = await import("./receipts/receiptChain.js");
      const publicKeys: string[] = [];
      try {
        const { getPublicKeyHistory } = await import("./crypto/keys.js");
        const { getPurposeKeyHistory } = await import("./keys/signingKeys.js");
        publicKeys.push(...getPurposeKeyHistory(process.cwd(), "receipt"), ...getPublicKeyHistory(process.cwd(), "monitor"));
      } catch { /* no keys */ }
      const result = verifyDelegationChain(receiptId, publicKeys, process.cwd());
      console.log(renderDelegationChainMarkdown(result));
      const { countStoredReceipts } = await import("./receipts/receiptChain.js");
      if (!result.valid && countStoredReceipts(process.cwd()) === 0) {
        // Otherwise "not found in store" reads as a mistyped id, when in fact
        // this workspace has never recorded a native or explicitly minted chain.
        console.log(
          chalk.yellow(
            "No chained receipts are recorded in this workspace, so no delegation chain can be traced yet."
          )
        );
      }
    });

  // ── Store consolidation ─────────────────────────────────────────────────
  const stores = program
    .command("evidence-stores")
    .description("Inspect the staged consolidation of databases outside evidence.sqlite");

  stores
    .command("parity")
    .description("Compare the legacy guard-event store against the consolidated one")
    .requiredOption("--workspace <dir>", "owning workspace")
    .option("--json", "Output as JSON")
    .action(async (opts: { workspace: string; json?: boolean }) => {
      const { compareGuardEventStores, currentStage } = await import(
        "./storage/consolidation/guardEventConsolidation.js"
      );
      const { workspace } = opts;
      const legacyDbPath = guardLegacyStorePath(workspace);
      const comparison = compareGuardEventStores({ workspace, legacyDbPath });
      if (opts.json) {
        console.log(JSON.stringify({ stage: currentStage(workspace), ...comparison }, null, 2));
        return;
      }
      console.log(chalk.bold("\nGuard event store parity"));
      console.log(chalk.gray("Stage:            "), currentStage(workspace));
      console.log(chalk.gray("Legacy rows:      "), comparison.legacyRows);
      console.log(chalk.gray("Consolidated rows:"), comparison.consolidatedRows);
      if (comparison.identical) {
        console.log(chalk.green("\nStores agree. Cutover is safe: run amc evidence-stores cutover."));
        return;
      }
      console.log(chalk.yellow("\nStores differ — do not cut over yet."));
      if (comparison.missingFromConsolidated.length > 0) {
        // Almost always history written before dual-write was switched on,
        // which is what backfill exists to close.
        console.log(
          chalk.gray("  Missing from evidence.sqlite:"),
          comparison.missingFromConsolidated.length,
          chalk.gray("(run: amc evidence-stores backfill)")
        );
      }
      if (comparison.missingFromLegacy.length > 0) {
        console.log(chalk.gray("  Present only in evidence.sqlite:"), comparison.missingFromLegacy.length);
      }
      if (comparison.divergent.length > 0) {
        // Same id, different content: not a timing gap, so backfill will not
        // fix it and cutover would silently pick a winner.
        console.log(chalk.red("  Same id, different content:"), comparison.divergent.length);
      }
      process.exitCode = 1;
    });

  stores
    .command("encrypt")
    .description("Encrypt existing inline evidence payloads under the ledger data key (P2-09)")
    .option("--key-provider <id>", "provider of the wrapping key for a new data key (default: file)")
    .option("--key-ref <id>", "wrapping key id: KMS ARN or name, Key Vault URL, PKCS#11 URI, or a vault wrap-key name")
    .option("--rotate-key", "add a new data key version first; old rows keep theirs")
    .option("--rewrap", "re-wrap every data key version (under --key-ref when given) and stop; no ciphertext changes")
    .option("--json", "Output as JSON")
    .action(async (opts: { keyProvider?: string; keyRef?: string; rotateKey?: boolean; rewrap?: boolean; json?: boolean }) => {
      const { encryptExistingLedger } = await import("./ledger/encryption/encryptMigration.js");
      const { rewrapDataKeys } = await import("./ledger/encryption/dataKeys.js");
      const { KEY_PROVIDER_IDS } = await import("./keys/provider.js");
      const workspace = process.cwd();
      const provider = KEY_PROVIDER_IDS.find((id) => id === (opts.keyProvider ?? "file"));
      if (!provider) throw new Error(`--key-provider must be one of ${KEY_PROVIDER_IDS.join(", ")}`);
      const ref = opts.keyRef ? { provider, id: opts.keyRef } : undefined;
      if (opts.rewrap) {
        const keys = await rewrapDataKeys(workspace, { ref });
        console.log(opts.json ? JSON.stringify({ rewrapped: keys.map((key) => key.keyVersion) }) : chalk.green(`Re-wrapped ${keys.length} ledger data key version(s).`));
        return;
      }
      const result = await encryptExistingLedger(workspace, { ref, rotateKey: opts.rotateKey });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(chalk.green(`Encrypted ${result.receipt.rowsEncrypted} row(s) under data key version ${result.receipt.keyVersion}; ${result.receipt.rowsSkipped} already encrypted.`));
      console.log(chalk.gray(`Chain head unchanged: ${result.receipt.chainHeadAfter}`));
      console.log(chalk.gray(`Signed receipt: ${result.receiptPath}`));
    });

  stores
    .command("worm-export")
    .description("Export signed retention segments to an object-lock (WORM) bucket under a retention lock that cannot be shortened (P2-09)")
    .requiredOption("--bucket <name>", "S3 bucket with Object Lock enabled")
    .requiredOption("--retain-days <n>", "retain each segment this many days after its last event")
    .option("--prefix <prefix>", "key prefix inside the bucket", "")
    .option("--region <region>", "bucket region (default: the AWS SDK's)")
    .option("--json", "Output as JSON")
    .action(async (opts: { bucket: string; retainDays: string; prefix: string; region?: string; json?: boolean }) => {
      const { exportRetentionSegments } = await import("./ops/retention/wormExport.js");
      const { s3ObjectLockTarget } = await import("./ops/retention/wormTargets.js");
      const days = Number(opts.retainDays);
      if (!Number.isInteger(days) || days < 1) throw new Error("--retain-days must be a positive integer");
      const receipt = await exportRetentionSegments({ workspace: process.cwd(), target: s3ObjectLockTarget({ bucket: opts.bucket, prefix: opts.prefix, region: opts.region }),
        retainUntil: (segment) => new Date(segment.endTs + days * 86_400_000) });
      if (opts.json) {
        console.log(JSON.stringify(receipt, null, 2));
        return;
      }
      console.log(chalk.green(`Exported ${receipt.segments} segment(s): ${receipt.uploaded.length} object(s) uploaded, ${receipt.alreadyPresent.length} already held under lock.`));
      console.log(chalk.gray(`Signed index: ${receipt.indexKey} (local copy ${receipt.localIndexPath})`));
      console.log(chalk.gray("WORM export designed for SEC 17a-4-style retention; AMC makes no regulatory claim about it."));
    });

  stores
    .command("worm-verify")
    .description("Verify a downloaded WORM export offline against a trust list (P2-09)")
    .requiredOption("--index <file>", "the downloaded worm-export-index.json object")
    .requiredOption("--objects <dir>", "directory holding the downloaded objects by key")
    .requiredOption("--trust-list <file>", "signed trust list pinning the artifact-seal key")
    .action(async (opts: { index: string; objects: string; trustList: string }) => {
      const { verifyWormExport } = await import("./ops/retention/wormExport.js");
      const verdict = verifyWormExport({ indexFile: opts.index, objectsDir: opts.objects, trustList: opts.trustList });
      if (verdict.ok) {
        console.log(chalk.green("WORM export verified: every object, segment signature and chain link checks out under the pinned key."));
        return;
      }
      for (const error of verdict.errors) console.log(chalk.red(`  ${error}`));
      process.exitCode = 1;
    });

  stores
    .command("migrate")
    .description("Copy this SQLite workspace's session history to Postgres, check parity, then pin the Postgres session store (P2-09)")
    .requiredOption("--to <backend>", "target session store (postgres)")
    .option("--json", "Output as JSON")
    .action(async (opts: { to: string; json?: boolean }) => {
      if (opts.to !== "postgres") throw new Error("--to must be postgres");
      const { migrateSqliteToPostgres } = await import("./persistence/postgres/postgresMigration.js");
      const result = migrateSqliteToPostgres(process.cwd());
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      const rows = Object.entries(result.receipt.rowsCopied).map(([table, n]) => `${table} ${n}`).join(", ");
      console.log(chalk.green(`Copied ${rows} to Postgres chain ${result.receipt.chainId}; parity and determinism checks passed.`));
      console.log(chalk.gray(`Chain head (both stores): ${result.receipt.postgresChainHead}`));
      console.log(chalk.gray(`Signed receipt: ${result.receiptPath}`));
      console.log(chalk.gray("This workspace's session store is now postgres."));
    });

  stores
    .command("cutover")
    .description("Move this workspace's guard events to evidence.sqlite, only when parity is identical (P2-09)")
    .requiredOption("--workspace <dir>", "owning workspace")
    .action(async ({ workspace }: { workspace: string }) => {
      const { cutOverGuardEvents, guardEventStagePath } = await import("./storage/consolidation/guardEventConsolidation.js");
      const { protectedLedgerEnabled } = await import("./ledger/encryption/protectedProfile.js");
      const legacyDbPath = guardLegacyStorePath(workspace);
      const { cutOver, comparison } = cutOverGuardEvents({ workspace, legacyDbPath });
      if (!cutOver) {
        console.log(chalk.red("Cutover refused: the stores differ. Run amc evidence-stores parity, then backfill if rows are missing."));
        process.exitCode = 1;
        return;
      }
      console.log(chalk.green(`Cut over at ${comparison.legacyRows} identical row(s). Guard events now read and write evidence.sqlite.`));
      console.log(chalk.gray(protectedLedgerEnabled(workspace)
        ? `Signed protected cutover: ${guardEventStagePath(workspace)}. Preserve the untouched legacy copy under the hold-aware runbook; plaintext rollback is disabled.`
        : `The legacy file is untouched. To revert, delete ${guardEventStagePath(workspace)} or set AMC_GUARD_EVENTS_STAGE=DUAL_WRITE.`));
    });

  stores
    .command("backfill")
    .description("Copy guard events written before dual-write into evidence.sqlite")
    .requiredOption("--workspace <dir>", "owning workspace")
    .action(async ({ workspace }: { workspace: string }) => {
      const { backfillGuardEvents, compareGuardEventStores } = await import(
        "./storage/consolidation/guardEventConsolidation.js"
      );
      const legacyDbPath = guardLegacyStorePath(workspace);
      // Additive and idempotent: it inserts what is absent, rewrites nothing,
      // and never touches the legacy file.
      const { copied } = backfillGuardEvents({ workspace, legacyDbPath });
      console.log(chalk.green(`Copied ${copied} guard event(s) into evidence.sqlite.`));
      const comparison = compareGuardEventStores({ workspace, legacyDbPath });
      console.log(
        comparison.identical
          ? chalk.green("Stores now agree.")
          : chalk.yellow("Stores still differ — run: amc evidence-stores parity")
      );
    });
}

/**
 * Renders a ledger verdict together with what it actually rests on.
 *
 * Every signature is checked against `.amc/keys/monitor_ed25519.pub`, which lives inside the workspace, so someone
 * who can rewrite the evidence can replace that key and re-sign everything (tests/ledgerTrustRootAnchor.test.ts does
 * exactly that). Since P0-09 an unanchored verdict is a failure, not a pass with a note: only a monitor key pinned
 * outside the workspace turns it into evidence, and --allow-unanchored gives an integrity-only result. A verdict that
 * held names the open sessions it found (a running Studio's gateway, an in-flight request): observed facts, not errors.
 * Payloads this process could not open (B1: a locked vault) make it NOT EVALUATED: never PASSED, never FAILED.
 */
export function renderLedgerVerdict(result: Pick<VerifyResult, "ok" | "trustRoot" | "sessions" | "payloadsNotEvaluated" | "quarantinedSessions" | "rollbackChecked">
  & { status?: string } & Partial<SessionSealDowngradeStatus>
  & Partial<Pick<VerifyResult, "errors" | "headAnchor">>, allowUnanchored = false): string {
  const open = result.sessions.liveLegacy, notEvaluated = result.payloadsNotEvaluated ?? [];
  const rollback = (result.rollbackChecked === false ? `\n  ${QUARANTINE_ROLLBACK_UNCHECKED}` : "")
    + sealVerificationNotes(result).map(note => `\n  ${note}`).join("");
  if (result.status === SEAL_CHECK_UNAVAILABLE || result.status === HEAD_ANCHOR_UNAVAILABLE || result.status === HEAD_ANCHOR_IDENTITY_CHANGED
    || result.status === HEAD_ANCHOR_REANCHOR_NEEDED) {
    const headline = chalk.yellow(result.status === HEAD_ANCHOR_IDENTITY_CHANGED ? "Ledger verification NOT EVALUATED (workspace identity changed at this path)"
      : result.status === HEAD_ANCHOR_REANCHOR_NEEDED ? "Ledger verification NOT EVALUATED (this evidence is anchored at another path on this machine)"
      : `Ledger verification NOT EVALUATED (${result.status === SEAL_CHECK_UNAVAILABLE ? "seal check" : "head anchor"} unavailable)`);
    const unanchored = result.trustRoot.anchored ? "" : `\n${renderHeldVerdict(result.trustRoot, false, false)}`;
    return headline + unanchored + rollback;
  }
  if (!result.ok && !result.status && (result.errors?.length !== 0 || notEvaluated.length === 0)) {
    return chalk.red("Ledger verification FAILED") + rollback;
  }
  const quarantined = result.quarantinedSessions?.length ?? 0;
  return (notEvaluated.length > 0
    ? `${chalk.yellow("Ledger verification NOT EVALUATED")}\n${chalk.gray(`  ${describePayloadsNotEvaluated(notEvaluated)}`)}`
    : renderHeldVerdict(result.trustRoot, allowUnanchored, quarantined > 0))
    + (open.length > 0 ? `\n${chalk.gray(`  ${describeOpenSessions(open, Date.now())}`)}` : "")
    + (quarantined ? `\n  ${quarantined} ${quarantined === 1 ? "session remains" : "sessions remain"} quarantined. Run amc session verify --orphans to see them.` : "")
    + rollback;
}

function renderHeldVerdict(trustRoot: VerifyResult["trustRoot"], allowUnanchored: boolean, hasQuarantined: boolean): string {
  const fingerprint = trustRoot.monitorFingerprint;
  if (trustRoot.anchored) {
    const verdict = hasQuarantined ? chalk.yellow("Ledger verified with quarantined sessions") : chalk.green("Ledger verification PASSED");
    return `${verdict}\n${chalk.gray(`  Anchored to the pinned monitor key ${fingerprint ?? ""}`)}`;
  }
  const admission = trustRoot.monitorAdmission;
  if (admission && isKeyRefused(admission)) {
    return chalk.red(`Ledger verification FAILED: monitor key ${admission.status}. ${admission.detail ?? ""}`);
  }
  const headline = allowUnanchored
    ? chalk.yellow("Ledger integrity verified, UNTRUSTED: UNANCHORED (--allow-unanchored). This checks internal consistency only.")
    : chalk.red(LEDGER_UNANCHORED_MESSAGE);
  // The full key id, so an operator can compare it with the fingerprint recorded outside the workspace and pin that.
  return `${headline}\n${chalk.gray(`  Signed by monitor key ${fingerprint ?? "(absent)"}, read from inside the workspace.`)}`;
}
