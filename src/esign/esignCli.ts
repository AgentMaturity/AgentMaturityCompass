import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { Command } from "commander";
import { listVerifiedUsers } from "../auth/authApi.js";
import type { ApprovalDecisionRecord } from "../approvals/approvalSchemas.js";
import { loadTrustContext } from "../trust/trustContext.js";
import { toErrorMessage } from "../utils/errors.js";
import { sha256Hex } from "../utils/hash.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { readEsignatureRow } from "./esignLedger.js";
import { buildEsignManifest, requestsOf, workspaceEsignReport } from "./esignManifest.js";
import { readEsignPolicy } from "./esignPolicy.js";
import { installEsignPolicy, removeEsignPolicy } from "./esignPolicyAdmin.js";
import { ESIGN_LIMITS, manifestationLine } from "./esignRecord.js";
import { makeEsignature } from "./esignSign.js";
import type { SignedRecord } from "./esignSchemas.js";
import { checkApprovalSignatures, checkFileSignatures, checkPackageSignatures, esignReport, type EsignReport } from "./esignVerify.js";

const out = (text: string) => console.log(escapeTerminalControls(text));
const err = (text: string) => console.error(escapeTerminalControls(text));

function fail(error: unknown, json?: boolean): void {
  const message = toErrorMessage(error);
  if (json) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
  else err(message);
  process.exitCode = 1;
}

function sinceOf(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const ts = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  if (!Number.isFinite(ts)) throw new Error("--since takes an RFC 3339 date or an epoch-millisecond timestamp.");
  return ts;
}

function printReport(report: EsignReport & { policy?: string }, json?: boolean): void {
  if (json) console.log(JSON.stringify(report, null, 2));
  else {
    out(report.status === "verified" ? "Electronic signatures verified." : report.status === "invalid"
      ? "Electronic signature verification failed." : "A required electronic signature is missing (esign-required-missing).");
    if (report.policy !== undefined) out(`esign policy: ${report.policy}`);
    for (const record of report.records) {
      out(`${record.record.kind} ${record.record.id}: ${record.status}`);
      for (const signature of record.signatures) {
        out(`  ${signature.manifestation}`);
        if (signature.reasons.length > 0) out(`  invalid: ${signature.reasons.join(", ")}`);
      }
      for (const missing of record.missing) out(`  missing signature: ${missing}`);
    }
    for (const orphan of report.orphans) out(`orphan ${orphan.signatureId}: a signature row no decision embeds; it counts toward nothing.`);
    for (const notice of report.notices) out(notice);
  }
  process.exitCode = report.exitCode;
}

/**
 * Reads a validation package after it verifies under the operator's pinned trust (AMC home trust list and roots), as
 * `amc audit binder validation verify` does; never this workspace's own keys, which would only be a self-check (P0-09).
 */
async function verifiedPackageBody(file: string) {
  const { readValidationFile, verifyValidationPackage } = await import("../audit/validationPackage.js");
  const result = verifyValidationPackage(readValidationFile(file), loadTrustContext());
  if (!result.ok) throw new Error(`The validation package does not verify: ${result.reason}`);
  return result.body;
}

async function recordFor(workspace: string, opts: { file?: string; validationPackage?: string; label?: string }): Promise<SignedRecord> {
  if ((opts.file === undefined) === (opts.validationPackage === undefined)) throw new Error("Name exactly one of --file or --validation-package.");
  if (opts.file !== undefined) {
    const path = realpathSync(resolve(opts.file));
    if (!statSync(path).isFile()) throw new Error("--file must name a regular file.");
    const bytes = readFileSync(path);
    return { kind: "record-digest", fileName: basename(path), sizeBytes: bytes.length, sha256: sha256Hex(bytes), label: (opts.label ?? "").slice(0, 200) };
  }
  const body = await verifiedPackageBody(opts.validationPackage!);
  return { kind: "validation-package", agentId: body.agentId, type: body.type, packageDigestSha256: body.packageDigestSha256,
    binderSha256: body.binderSha256, workspaceSignerId: body.workspaceSignerId };
}

/** The TSA time recorded beside a signature, or null (claimed host clock) when none or the row cannot be read. */
function attestedOf(workspace: string, signatureId: string): { tsa: string; genTime: string } | null {
  try {
    const attested = readEsignatureRow(workspace, signatureId).time.attested;
    return attested === null ? null : { tsa: attested.tsa.subject, genTime: attested.genTime };
  } catch { return null; }
}

/** The manifestation lines for `approvals show`, with the registry's current name or revocation beside the recorded one. */
export function approvalSignatureLines(workspace: string, decisions: readonly ApprovalDecisionRecord[]): string[] {
  const signed = decisions.filter(decision => decision.esign !== undefined);
  if (signed.length === 0) return [];
  let users: ReturnType<typeof listVerifiedUsers>["users"] = [];
  try { users = listVerifiedUsers(workspace).users; } catch { /* the lines still show what was recorded */ }
  return signed.map(decision => {
    const record = decision.esign!.record;
    const current = users.find(user => user.userId === record.signer.userId);
    return manifestationLine(record, attestedOf(workspace, record.signatureId), { username: current?.username ?? null, revoked: current?.status === "REVOKED" });
  });
}

function registerPolicy(esign: Command): void {
  const policy = esign.command("policy").description("Show, install or remove the signed esign policy (.amc/esign-policy.yaml)");
  policy.command("show").option("--json", "print JSON").action((opts: { json?: boolean }) => {
    const state = readEsignPolicy(process.cwd());
    if (opts.json) console.log(JSON.stringify({ ok: state.state !== "invalid", ...state }, null, 2));
    else if (state.state === "absent") out("No esign policy is installed; no signature is required by this workspace.");
    else if (state.state === "invalid") err(`The esign policy is invalid: ${state.missing}`);
    else {
      out(`esign policy sequence ${state.sequence}, sha256 ${state.policySha256}, set ${state.by === "page" ? "in House rules" : "in a terminal"}`);
      for (const rule of state.policy.rules) out(`  ${rule.select}: decisions ${(rule.decisions ?? ["APPROVE_EXECUTE"]).join(", ")}; meanings ${(rule.meanings ?? ["any"]).join(", ")}; roles ${(rule.roles ?? ["request roles"]).join(", ")}`);
      out("Re-authentication: user name at sign-in and password re-entry at every signing.");
    }
    if (state.state === "invalid") process.exitCode = 1;
  });
  policy.command("install").requiredOption("--file <yaml>", "amc.esign-policy/v1 file").requiredOption("--session-token-file <path>", "owner session from amc approvals login")
    .action(async (opts: { file: string; sessionTokenFile: string }) => {
      try {
        const installed = await installEsignPolicy({ workspace: process.cwd(), bytes: readFileSync(resolve(opts.file)), sessionTokenFile: opts.sessionTokenFile });
        out(`Installed esign policy sequence ${installed.sequence} (sha256 ${installed.policySha256}).`);
        const pending = requestsOf(process.cwd()).filter(request => request.status === "PENDING" && request.esignRequirement === undefined).length;
        out(`Requests created from now on carry the requirement. ${pending} pending request(s) were created without one and keep their old rules; `
          + "deny them (amc approvals deny) or cancel them in Studio, then raise them again to apply the policy.");
      } catch (error) { fail(error); }
    });
  policy.command("remove").requiredOption("--session-token-file <path>", "owner session from amc approvals login").action((opts: { sessionTokenFile: string }) => {
    try {
      const removed = removeEsignPolicy({ workspace: process.cwd(), sessionTokenFile: opts.sessionTokenFile });
      out(removed.removed ? "Removed the esign policy with a signed journal entry. Requests created while it was on keep their requirement." : "No esign policy was installed.");
    } catch (error) { fail(error); }
  });
}

/** `amc esign`, registered from registerApprovalCliCommands so src/cli.ts gains no line. */
export function registerEsignCommands(program: Command): void {
  const esign = program.command("esign").description("Electronic signatures: user name at sign-in and password re-entry at every signing");
  esign.command("sign").description("Sign an exported file or a validation package (password prompt on this terminal only)")
    .option("--file <path>", "an exported file to sign by its sha256")
    .option("--validation-package <file>", "a validation package that verifies under your pinned trust")
    .requiredOption("--meaning <id>", "authorship, review, approval, responsibility, or an org: meaning from the policy")
    .requiredOption("--session-token-file <path>", "your session from amc approvals login")
    .option("--label <text>", "your own note for a file signature (at most 200 characters)")
    .option("--json", "print JSON")
    .action(async (opts: { file?: string; validationPackage?: string; meaning: string; sessionTokenFile: string; label?: string; json?: boolean }) => {
      try {
        const workspace = process.cwd();
        const record = await recordFor(workspace, opts);
        const signed = await makeEsignature({ workspace, sessionTokenFile: opts.sessionTokenFile, meaning: opts.meaning, record, request: null,
          requirement: null, selector: record.kind === "record-digest" ? "record-digest" : "validation-package" });
        if (opts.json) console.log(JSON.stringify({ ok: true, signatureId: signed.record.signatureId, chain: signed.chain, record: signed.record }, null, 2));
        else {
          out(manifestationLine(signed.record, attestedOf(workspace, signed.record.signatureId)));
          for (const notice of ESIGN_LIMITS) out(notice);
        }
      } catch (error) { fail(error, opts.json); }
    });
  esign.command("verify").description("Verify electronic signatures: exit 0 verified, 1 invalid, 3 esign-required-missing")
    .option("--agent <id>", "agent ID (with --approval, or to narrow --all)")
    .option("--approval <id>", "an approval request")
    .option("--file <path>", "an exported file")
    .option("--validation-package <file>", "a validation package")
    .option("--all", "every signature and every request that requires one")
    .option("--since <date>", "with --all: from this date")
    .option("--json", "print JSON")
    .action(async (opts: { agent?: string; approval?: string; file?: string; validationPackage?: string; all?: boolean; since?: string; json?: boolean }) => {
      try {
        const workspace = process.cwd();
        const chosen = [opts.approval, opts.file, opts.validationPackage, opts.all ? "all" : undefined].filter(value => value !== undefined);
        if (chosen.length !== 1) throw new Error("Choose one of --approval (with --agent), --file, --validation-package or --all.");
        if (opts.all) return printReport(workspaceEsignReport(workspace, { agentId: opts.agent, since: sinceOf(opts.since) }), opts.json);
        if (opts.approval !== undefined) {
          if (opts.agent === undefined) throw new Error("--approval needs --agent.");
          return printReport(esignReport([checkApprovalSignatures(workspace, opts.agent, opts.approval)]), opts.json);
        }
        if (opts.file !== undefined) return printReport(esignReport([checkFileSignatures(workspace, resolve(opts.file))]), opts.json);
        return printReport(esignReport([checkPackageSignatures(workspace, await verifiedPackageBody(opts.validationPackage!))]), opts.json);
      } catch (error) { fail(error, opts.json); }
    });
  esign.command("manifest").description("Write the machine-readable amc.esign-manifest/v1 for a record set (a derived index, not a signature)")
    .option("--agent <id>", "agent ID").option("--since <date>", "from this date").requiredOption("--out <file>", "new JSON file")
    .action((opts: { agent?: string; since?: string; out: string }) => {
      try {
        const manifest = buildEsignManifest(process.cwd(), { agentId: opts.agent, since: sinceOf(opts.since) });
        writeFileSync(resolve(opts.out), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flag: "wx" });
        out(`Wrote ${resolve(opts.out)} (${manifest.records.length} records, status ${manifest.status}).`);
      } catch (error) { fail(error); }
    });
  registerPolicy(esign);
}
