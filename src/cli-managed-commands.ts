import { readFileSync, writeFileSync } from "node:fs";
import type { Command } from "commander";
import { managedFloorReport, renderManagedFloorReport } from "./managed/managedReport.js";
import { parseManagedRoots, signManagedPolicy, verifyManagedEnvelope, type ManagedEnvelope } from "./managed/managedPolicy.js";
import { boundedFile } from "./standard/externalEvidenceFiles.js";
import { parseTrustJson } from "./trust/trustList.js";

const readJson = (path: string): unknown => parseTrustJson(boundedFile(path, 1024 * 1024), path);

function fail(error: unknown): void {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

/** `amc managed verify`: check a candidate organisation policy against a pin file or key ids, before it is installed. */
function verifyCandidate(file: string, opts: { roots?: string; root?: string[]; threshold?: string; json?: boolean }): void {
  if ((opts.roots === undefined) === (opts.root === undefined)) throw new Error("Give either --roots <managed-roots.json> or --root <keyId> (repeatable).");
  const pin = opts.roots !== undefined ? parseManagedRoots(readJson(opts.roots))
    : parseManagedRoots({ type: "amc.managed-roots", version: 1, roots: opts.root, threshold: Number(opts.threshold ?? "1") });
  const { policy, signerKeyIds } = verifyManagedEnvelope(readJson(file), pin, new Date());
  const out = { ok: true, policyId: policy.policyId, sequence: policy.sequence, issuedAt: policy.issuedAt, expiresAt: policy.expiresAt ?? null, signerKeyIds };
  console.log(opts.json ? JSON.stringify(out, null, 2)
    : `Verified organisation policy ${policy.policyId} #${policy.sequence}: issued ${policy.issuedAt}, ${policy.expiresAt === undefined ? "no expiry" : `expires ${policy.expiresAt}`}, signed by ${signerKeyIds.join(", ")}.`);
}

/** `amc managed sign`: the administrator signs a policy with an organisation Ed25519 key, on their own machine. */
function signCandidate(file: string, opts: { key: string; out: string; addTo?: string }): void {
  const addTo = opts.addTo === undefined ? undefined : readJson(opts.addTo) as ManagedEnvelope;
  const envelope = signManagedPolicy(readJson(file), readFileSync(opts.key, "utf8"), addTo);
  writeFileSync(opts.out, `${JSON.stringify(envelope, null, 2)}\n`, { mode: 0o644 });
  console.log(`Wrote ${opts.out}, signed by ${envelope.signatures.map(row => row.keyId).join(", ")}. Check it with: amc managed verify ${opts.out} --roots <managed-roots.json>`);
}

/**
 * HP-22: `amc managed show | verify | sign`. There is no install command: installing the floor means writing a root-owned
 * system folder, which a person or MDM does with sudo (docs/MANAGED_POLICY.md); AMC never runs sudo.
 */
export function registerManagedCommands(program: Command): void {
  const managed = program.command("managed").description("Show, check or sign the organisation floor (a signed policy above every workspace on this machine)");
  managed.command("show")
    .description("Show the organisation floor installed on this machine and where it is stricter than this workspace")
    .option("--workspace <dir>", "workspace directory to compare with (default: cwd)")
    .option("--json", "print JSON")
    .action((opts: { workspace?: string; json?: boolean }) => {
      const report = managedFloorReport(opts.workspace ?? process.cwd());
      console.log(opts.json ? JSON.stringify(report, null, 2) : renderManagedFloorReport(report));
      if (report.state === "refused") process.exitCode = 1;
    });
  managed.command("verify <file>")
    .description("Check a signed organisation policy before installing it")
    .option("--roots <file>", "a managed-roots.json pin to check against")
    .option("--root <keyId...>", "pinned organisation key id(s), instead of --roots")
    .option("--threshold <n>", "signatures needed with --root (default 1)")
    .option("--json", "print JSON")
    .action((file: string, opts: { roots?: string; root?: string[]; threshold?: string; json?: boolean }) => {
      try { verifyCandidate(file, opts); } catch (error) { fail(error); }
    });
  managed.command("sign <policy>")
    .description("Sign an organisation policy with an Ed25519 key (for the administrator)")
    .requiredOption("--key <pem>", "the organisation's Ed25519 private key (PEM)")
    .requiredOption("--out <file>", "where to write the signed policy")
    .option("--add-to <file>", "add this signature to an already signed copy (key rotation)")
    .action((file: string, opts: { key: string; out: string; addTo?: string }) => {
      try { signCandidate(file, opts); } catch (error) { fail(error); }
    });
}
