import type { Command } from "commander";
import { readFileSync, writeFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import chalk from "chalk";
import { finishVerify, sealCheckVerdict, trustFromFlags, withTrustFlags, type TrustFlags } from "./cli-trust-flags.js";
import { artifactClaim, printClaimResult, withClaimFields } from "./cli/claimOutput.js";
import { envelopeForFailedVerification } from "./claims/eligibility/adapters/results.js";
import { extractSessionExportJson, type ExtractedSessionExport } from "./observability/sessionExportHtml.js";
import { admitKey, buildVerifierReport, withPins } from "./trust/index.js";
import { boundedFile } from "./standard/externalEvidenceFiles.js";
import { sha256Hex } from "./utils/hash.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

function isSealedBundle(doc: unknown): boolean {
  return doc !== null && typeof doc === "object" && "kind" in doc && doc.kind === "amc.session-export";
}

function exportExtension(path: string): string {
  return extname(path).toLowerCase();
}

function isHtmlExport(ext: string): boolean {
  return ext === ".html" || ext === ".htm";
}

/**
 * The extension picks the parser. HTML must match the viewer's canonical rendering. JSON with the legacy bundle
 * discriminator retains its original parsing rules. Viewer JSON must match the canonical `--json-out` form.
 */
export function parseSessionExportFile(path: string, text: string): ExtractedSessionExport {
  const ext = exportExtension(path);
  if (isHtmlExport(ext)) return extractSessionExportJson(text);
  if (ext !== ".json") return { doc: null, error: `unsupported export file extension ${ext || "(none)"}: use .html, .htm or .json` };
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return { doc: null, error: "the file is not valid JSON" }; }
  if (!isSealedBundle(doc) && JSON.stringify(doc, null, 2) !== text) {
    return { doc: null, error: "the file is not the canonical --json-out form of its document: it was edited or reformatted" };
  }
  return { doc, error: null };
}

interface ExportOptions {
  out: string;
  portable?: boolean;
  manifest?: boolean;
  expectMonitor?: string;
  json?: boolean;
  includeContent?: boolean;
  decryptContent?: boolean;
  jsonOut?: string;
}

async function writeSessionExport(id: string, opts: ExportOptions): Promise<void> {
  const outFile = resolve(opts.out);
  const ext = exportExtension(outFile);
  const workspace = process.cwd();
  if (opts.manifest) {
    if (!opts.expectMonitor || ext !== ".json" || opts.portable || opts.includeContent || opts.decryptContent || opts.jsonOut !== undefined)
      throw new Error("--manifest needs --expect-monitor and a new .json file. Use it without --portable or viewer options.");
    const { exportRunManifest } = await import("./attest/runManifest.js");
    const { manifest, runCode } = exportRunManifest(workspace, id, trustFromFlags(opts, ["ledger-row"]), { expectedMonitor: opts.expectMonitor });
    writeFileSync(outFile, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    console.log(opts.json ? JSON.stringify({ outFile, runCode }) :
      escapeTerminalControls(`Saved a signed run summary to ${outFile}.\nKeep this code separately to verify it later.\n${runCode}`));
    return;
  }
  if (opts.portable) {
    if (ext !== ".json" || opts.includeContent || opts.decryptContent || opts.jsonOut !== undefined) {
      throw new Error("--portable needs a new .json output and accepts no viewer options");
    }
    if (!opts.expectMonitor) throw new Error("--portable requires --expect-monitor");
    const { exportPortableSession } = await import("./attest/portableSession.js");
    const records = exportPortableSession(workspace, id, opts.expectMonitor, trustFromFlags({ expectMonitor: opts.expectMonitor }, ["ledger-row"]));
    writeFileSync(outFile, JSON.stringify(records, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    const summary = { outFile, eventCount: records.eventCount, receiptCount: records.receipts.length, artifactKeyId: records.artifactKeyId };
    console.log(opts.json ? JSON.stringify(summary) : `Wrote one TRACE record and ${records.receipts.length} DSSE receipts to ${outFile}`);
    return;
  }
  if (opts.expectMonitor !== undefined) throw new Error("Use --expect-monitor with --portable or --manifest on export");
  let monitorKeyFingerprint: string;
  let eventCount: number;
  let description = "";
  let metadataNote = false;
  let orphanCount = 0;
  if (ext === ".json") {
    if (opts.includeContent || opts.decryptContent || opts.jsonOut !== undefined) {
      throw new Error("The viewer options require an .html or .htm --out path. A .json --out path writes the sealed bundle.");
    }
    const { exportSessionBundle } = await import("./evidence/sessionExport.js");
    const bundle = exportSessionBundle({ workspace, sessionId: id });
    writeFileSync(outFile, `${JSON.stringify(bundle, null, 2)}\n`, { mode: 0o600 });
    monitorKeyFingerprint = bundle.descriptor.monitorKeyFingerprint;
    eventCount = bundle.rows.length;
  } else {
    if (!isHtmlExport(ext)) throw new Error("Choose an .html, .htm or .json --out path.");
    if (opts.jsonOut !== undefined && exportExtension(opts.jsonOut) !== ".json") throw new Error("--json-out requires a .json path.");
    const { buildSessionExport } = await import("./observability/sessionExport.js");
    const { renderSessionExportHtml } = await import("./observability/sessionExportHtml.js");
    const doc = buildSessionExport({ workspace, sessionId: id, includeContent: opts.includeContent === true,
      decryptContent: opts.decryptContent === true, onOrphans: count => { orphanCount = count; } });
    writeFileSync(outFile, renderSessionExportHtml(doc), { mode: 0o600 });
    if (opts.jsonOut !== undefined) writeFileSync(resolve(opts.jsonOut), JSON.stringify(doc, null, 2), { mode: 0o600 });
    monitorKeyFingerprint = doc.monitorKeyFingerprint;
    eventCount = doc.rows.length;
    metadataNote = doc.content === null;
    description = ` (${eventCount} rows, ${metadataNote ? "payload digests only" : "content included"}, tail ${doc.record?.ended_ts != null ? "sealed" : "unproven"})`;
  }
  if (orphanCount) {
    const { sessionOrphanWarning } = await import("./session/sessionOrphanDisposition.js");
    console.error(sessionOrphanWarning(orphanCount));
  }
  if (opts.json) {
    console.log(JSON.stringify({ outFile, sessionId: id, eventCount, monitorKeyFingerprint }, null, 2));
    return;
  }
  console.log(chalk.green(`Wrote ${outFile}${description}`));
  if (metadataNote) console.log(chalk.gray("  signed row metadata is embedded verbatim: provider failure messages, approval questions and answer reasons included"));
  console.log(chalk.gray("  monitor key fingerprint (share out of band; verify with --expect-monitor):"));
  console.log(`  ${monitorKeyFingerprint}`);
}

async function checkSessionExport(path: string, extracted: ExtractedSessionExport, pin: string, acceptUnverifiableContent: boolean) {
  const { doc } = extracted;
  if (exportExtension(path) === ".json" && isSealedBundle(doc)) {
    const { verifySessionExport } = await import("./evidence/sessionExport.js");
    const verdict = verifySessionExport({ bundle: doc, expectedMonitorFingerprint: pin });
    const pem = verdict.monitorPublicKeyPem;
    const details = verdict.sessionId === null ? [] : [
      `  session ${verdict.sessionId}: ${verdict.eventCount} rows, descriptor ${verdict.descriptorSha256}`,
      `  monitor key ${pem === null ? "none" : sha256Hex(pem)}`
    ];
    return { verdict, pem, details, warnings: verdict.warnings, sealed: verdict.integrity === "pass", rows: verdict.eventCount ?? 0 };
  }
  const { verifySessionExport } = await import("./observability/sessionExport.js");
  const checked = verifySessionExport(doc, { expectedFingerprint: pin, acceptUnverifiableContent });
  const verdict = extracted.error === null ? checked : { ...checked, ok: false, integrity: "fail" as const, warnings: [], errors: [extracted.error, ...checked.errors] };
  const pem = doc !== null && typeof doc === "object" && "monitorPublicKeyPem" in doc && typeof doc.monitorPublicKeyPem === "string"
    ? doc.monitorPublicKeyPem : null;
  const { verified, unverifiable, unavailable } = verdict.content;
  const accepted = unverifiable > 0 && acceptUnverifiableContent ? " (accepted as display-only)" : "";
  const details = [`rows checked: ${verdict.rowsChecked}; tail ${verdict.tail}; content verified ${verified}, unverifiable (redacted, truncated or spilled) ${unverifiable}${accepted}, unavailable ${unavailable}`];
  const warnings = extracted.error === null && verdict.tail === "unproven"
    ? ["the session is not sealed (a chat closed with /exit stays open so it can be continued): events after the last one shown would not be noticed"] : verdict.warnings;
  return { verdict, pem, details, warnings, sealed: verdict.tail === "sealed", rows: verdict.rowsChecked };
}

/** UX-05: one plain line on what a passing check covered and what it did not. */
function sessionExportCheckedLine(rows: number, sealed: boolean): string {
  return `Session export checked: ${rows} recorded events are unchanged and signed by the monitor key you pinned; `
    + (sealed ? "the session is sealed, so none is missing at the end. " : "the session is NOT sealed, so events after the last one shown would not be noticed. ")
    + "Not checked: a public log anchor, and whether what the records say is true.";
}

async function checkRunCode(path: string, opts: TrustFlags & { runCode: string; acceptUnverifiableContent?: boolean }) {
  let context: ReturnType<typeof trustFromFlags> = {
    mode: "pinned", asOf: new Date(), lists: [], explicitPins: [], distrust: [], allowUnanchored: false, allowUnpinned: false
  };
  const artifact = { kind: "run-manifest", path, sha256: "" };
  const anchoring = { status: "not-applicable" as const, detail: null };
  const claim = artifactClaim("session:verify-export");
  const invalidFlags = opts.expectMonitor !== undefined || opts.acceptUnverifiableContent || opts.allowUnanchored;
  const refusal = invalidFlags ? "A summary cannot check monitor pins, ledger content or anchoring. Use a full session export."
    : "The run summary could not be verified. Check the file, code and trusted keys.";
  const { readRunSummary, UnsupportedRunSummary } = await import("./attest/runManifestSchema.js");
  try {
    if (invalidFlags) throw new Error(refusal);
    const { verifyRunCode, verifyReplyCheck } = await import("./attest/runManifestVerification.js");
    const bytes = boundedFile(path, 4_010_000);
    artifact.sha256 = sha256Hex(bytes);
    const { run, publicKeyPem, key } = verifyRunCode(readRunSummary(bytes), String(opts.runCode).trim());
    const checked = verifyReplyCheck(run, key);
    const decision = !run.trial?.check ? [] : [checked
      ? `Separate reply check ${checked.status === "passed" ? "passed" : "did not pass"}. ${checked.rules.filter(rule => rule.passed).length} of ${checked.rules.length} text rules passed.`
      : "No signed reply check was recorded."];
    context = withPins(trustFromFlags(opts, ["artifact-seal"]),
      [{ keyId: key, purposes: ["artifact-seal"], origin: "--run-code" }]);
    const report = buildVerifierReport({ artifact, context, integrityErrors: [], anchoring,
      warnings: ["This checks the signed summary only. It cannot establish completeness, correctness, safety or compliance."],
      signatures: [admitKey({ publicKeyPem, purpose: "artifact-seal", signature: "signed run summary", context })] });
    const incomplete = opts.requireSealCheck && report.trusted ? "A summary contains no local seal checkpoint." : undefined;
    const ok = report.trusted && !incomplete;
    finishVerify("Run summary", report, { json: opts.json, incomplete,
      result: { ok, report: { ...report, trusted: ok }, ...(ok ? { run, ...(run.trial?.check ? { replyCheck: checked } : {}) } : {}), incomplete }, claim,
      passedHeadline: "Signature and run match your code.", details: [...decision, report.warnings[0]!] });
  } catch (error) {
    const unsupported = error instanceof UnsupportedRunSummary ? error : null;
    const report = buildVerifierReport({ artifact, context, integrityErrors: [unsupported?.message ?? refusal], anchoring, signatures: [] });
    finishVerify("Run summary", report, { json: opts.json, result: { ok: false, report, ...(unsupported ? { code: unsupported.code } : {}) }, claim });
  }
}

export function registerSessionExportCommands(session: Command): void {
  session
    .command("export")
    .description("Export a session for offline verification as an HTML viewer or a sealed JSON bundle")
    .argument("<id>", "session id")
    .requiredOption("--out <path>", ".html or .htm for a viewer, .json for a sealed bundle")
    .option("--json", "Print the export result as JSON")
    .option("--include-content", "Embed redacted, bounded message and tool text in the viewer, unless ledger payload encryption is enabled")
    .option("--decrypt-content", "With --include-content, allow decrypting encrypted blobs or spills for the viewer")
    .option("--json-out <path>", "Also write the viewer's document to this .json file")
    .option("--portable", "Export a signed TRACE record and DSSE receipt statements for a sealed SQLite session")
    .option("--manifest", "Save a signed summary of a native run without prompt or reply text")
    .option("--expect-monitor <sha256>", "Required monitor fingerprint for --portable or --manifest")
    .action(async (id: string, opts: ExportOptions) => {
      try { await writeSessionExport(id, opts); }
      catch (error) {
        console.error(chalk.red(`Export refused: ${error instanceof Error ? error.message : String(error)}`));
        process.exitCode = 1;
      }
    });

  withTrustFlags(session
    .command("verify-export")
    .description("Verify an exported session offline against a pinned monitor key fingerprint")
    .argument("<file>", "an .html or .htm viewer, a sealed .json bundle, or the .json written by --json-out")
    .option("--accept-unverifiable-content", "Accept redacted, truncated or spilled viewer content as display-only")
    .option("--run-code <code>", "Verify a signed run summary using the code saved separately at export")
    .option("--json", "Output as JSON"), { expectMonitor: true, ledgerOnly: true, sealCheck: true })
    .action(async (file: string, opts: TrustFlags & { acceptUnverifiableContent?: boolean; runCode?: string }) => {
      if (opts.runCode !== undefined) return checkRunCode(resolve(file), { ...opts, runCode: opts.runCode });
      const pin = opts.expectMonitor?.trim().toLowerCase();
      if (pin === undefined || !/^[0-9a-f]{64}$/.test(pin)) {
        console.error(chalk.red("--expect-monitor <sha256> is required and must be a 64-hex fingerprint obtained out of band"));
        process.exit(1);
      }
      const path = resolve(file);
      let bytes: Buffer;
      try { bytes = readFileSync(path); }
      catch (error) {
        console.error(chalk.red(`Cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`));
        process.exit(1);
      }
      const text = bytes.toString("utf8");
      const extracted = Buffer.from(text, "utf8").equals(bytes)
        ? parseSessionExportFile(path, text) : { doc: null, error: "the file is not valid UTF-8" };
      const { verdict, pem, details, warnings, sealed, rows } = await checkSessionExport(path, extracted, pin, opts.acceptUnverifiableContent === true);
      const context = trustFromFlags({ ...opts, expectMonitor: pin }, ["ledger-row"]);
      const checked = buildVerifierReport({ artifact: { kind: "session-export", path, sha256: sha256Hex(bytes) }, context,
        integrityErrors: verdict.errors, anchoring: { status: "not-applicable", detail: null }, warnings,
        signatures: [admitKey({ publicKeyPem: pem, purpose: "ledger-row", signature: "session rows and seal", context })] });
      const legacy = verdict.integrity === "legacy-seal";
      const strict = sealCheckVerdict({ ok: (verdict.ok || legacy) && checked.issuerAdmission.status === "pass", sealDowngradeChecked: false }, opts);
      const notes = strict.status === undefined ? warnings : [...warnings, "A portable export does not contain the workspace's seal checkpoint."];
      const report = legacy || strict.status !== undefined ? { ...checked, integrity: { status: "not-evaluated" as const, errors: [...notes] },
        warnings: [...notes], trusted: false } : checked;
      const result = { ...verdict, ...strict, ok: report.trusted, legacySeals: legacy ? 1 : 0, sealDowngradeChecked: false, report };
      const claim = artifactClaim("session:verify-export");
      if ((legacy || strict.status !== undefined) && report.issuerAdmission.status === "pass") {
        const incomplete = envelopeForFailedVerification(claim, false);
        if (opts.json) console.log(escapeTerminalControls(JSON.stringify(withClaimFields(result, incomplete), null, 2)));
        else {
          console.log(chalk.yellow("Session export integrity INCOMPLETE"));
          printClaimResult(incomplete, {});
          for (const warning of notes) console.log(warning);
        }
        process.exit(3);
      }
      finishVerify("Session export", report, { json: opts.json, result, details, claim, passedHeadline: sessionExportCheckedLine(rows, sealed) });
    });
}
