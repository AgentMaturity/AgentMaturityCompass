import { resolve } from "node:path";
import { Option, type Command } from "commander";
import { trustFromFlags, type TrustFlags } from "../cli-trust-flags.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { validationTypes, type ValidationType } from "../compliance/validationCatalogues.js";

interface BuildOptions extends TrustFlags {
  type: ValidationType;
  agent: string;
  since?: string;
  out?: string;
  json?: boolean;
  notApplicable?: string;
  reason?: string;
  sessionTokenFile?: string;
  release?: string;
  releasePubkey?: string;
}

/** HP-41: the release key is admitted for the release purpose only, by --release-pubkey or a trusted list. */
function releaseInput(options: BuildOptions) {
  if (options.releasePubkey !== undefined && options.release === undefined) throw new Error("Use --release-pubkey with --release.");
  if (options.release === undefined) return undefined;
  const pubkey = options.releasePubkey === undefined ? undefined : resolve(options.releasePubkey);
  return { file: resolve(options.release), pubkey, trust: trustFromFlags({ trustList: options.trustList, trustRoot: options.trustRoot, pubkey }, ["release"]) };
}

function startTime(value: string | undefined): number {
  if (value === undefined) return 0;
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(value)) {
    throw new Error("Use a date (YYYY-MM-DD) or a UTC timestamp for --since.");
  }
  const ts = Date.parse(value);
  if (!Number.isFinite(ts) || new Date(ts).toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new Error("The --since date is invalid.");
  }
  return ts;
}

function failed(error: unknown, json?: boolean) {
  const reason = escapeTerminalControls(error instanceof Error ? error.message : "Evidence package operation failed.");
  if (json) console.log(JSON.stringify({ ok: false, reason }));
  else console.error(reason);
  process.exitCode = 1;
}

async function build(options: BuildOptions) {
  try {
    const { buildValidationPackage } = await import("./validationPackage.js");
    const { notApplicable, reason, sessionTokenFile } = options;
    if ([notApplicable, reason, sessionTokenFile].some(value => value !== undefined) && !(notApplicable && reason?.trim() && sessionTokenFile)) {
      throw new Error("Use --not-applicable, --reason and --session-token-file together to record a person's decision.");
    }
    const out = await buildValidationPackage({ workspace: process.cwd(), agentId: options.agent, type: options.type, now: Date.now(),
      since: startTime(options.since), out: options.out, trust: trustFromFlags(options, ["config-signature"]),
      notApplicable: notApplicable && reason && sessionTokenFile ? { controlId: notApplicable, reason, sessionTokenFile } : undefined,
      release: releaseInput(options) });
    if (options.json) console.log(escapeTerminalControls(JSON.stringify(out)));
    else {
      console.log(`Evidence package ${escapeTerminalControls(out.packagePath)}`);
      console.log(`Printable binder ${escapeTerminalControls(out.binderPath)}`);
    }
  } catch (error) {
    failed(error, options.json);
  }
}

async function verify(file: string, options: TrustFlags & { binder?: string; against?: string }) {
  try {
    const { compareValidationWorkspace, readValidationFile, verifyValidationPackage } = await import("./validationPackage.js");
    const trust = trustFromFlags(options, ["artifact-seal"]);
    const result = verifyValidationPackage(readValidationFile(file), trust, options.binder === undefined ? undefined : readValidationFile(options.binder));
    if (!result.ok) return failed(new Error(result.reason), options.json);
    const { body, ...receipt } = result;
    const comparison = options.against === undefined ? undefined : await compareValidationWorkspace(body, options.against, trust);
    if (comparison && !comparison.matches) process.exitCode = 1;
    // HP-40: signatures over this package live in the --against workspace; null (nothing added) unless signatures are in use there.
    const esign = options.against === undefined ? null : await (await import("../esign/esignPackageReport.js")).packageEsignReport(options.against, body);
    if (esign !== null && esign.exitCode !== 0 && process.exitCode !== 1) process.exitCode = esign.exitCode;
    if (options.json) console.log(JSON.stringify({ ...receipt, ok: comparison?.matches ?? true, comparison, ...(esign === null ? {} : { esign }) }));
    else {
      for (const line of esign?.lines ?? []) console.log(escapeTerminalControls(line));
      console.log(receipt.binderChecked ? "Package signature, control states and binder verified." : "Package signature and control states verified.");
      if (comparison?.matches) console.log("The workspace control evidence matches.");
      if (comparison?.installationCarriedForward) console.log("The installation record was carried forward from the package, not checked again.");
      for (const change of comparison?.differences ?? []) {
        console.log(escapeTerminalControls(`${change.controlId} · package ${change.expected} · workspace ${change.actual} · ${change.fields.join(", ")}`));
      }
    }
  } catch (error) {
    failed(error, options.json);
  }
}

export function registerValidationCommands(binder: Command): Command {
  const validation = binder.command("validation").description("Build or verify an evidence package for review");
  validation.command("build").description("Build a signed evidence package and printable binder")
    .addOption(new Option("--type <type>", "evidence catalogue").choices([...validationTypes]).makeOptionMandatory())
    .requiredOption("--agent <id>", "agent whose evidence to collect")
    .option("--since <date>", "include records from this UTC date or timestamp")
    .option("--out <file>", "new .json file inside the workspace")
    .option("--not-applicable <control>", "record a person's applicability decision for one control")
    .option("--reason <text>", "reason to record with the applicability decision")
    .option("--session-token-file <path>", "owner or auditor approval login token file")
    .option("--release <file>", "signed .amcrelease this host was installed from (iq-oq-pq)")
    .option("--release-pubkey <file>", "pin an independently obtained release public key")
    .option("--pubkey <file>", "pin an independently obtained config-signing public key")
    .option("--expect-monitor <sha256>", "pin an independently obtained ledger key fingerprint")
    .option("--trust-list <file>", "use a signed trust list", collect)
    .option("--trust-root <sha256>", "pin a trust list root", collect)
    .option("--json", "print the result as JSON")
    .action(build);
  validation.command("verify").description("Check an evidence package offline").argument("<package>")
    .option("--binder <file>", "also verify the printable binder")
    .option("--against <workspace>", "rebuild the control evidence from this workspace without publishing a package")
    .option("--pubkey <file>", "pin an independently obtained auditor public key")
    .option("--expect-monitor <sha256>", "pin an independently obtained ledger key for workspace comparison")
    .option("--trust-list <file>", "use a signed trust list", collect)
    .option("--trust-root <sha256>", "pin a trust list root", collect)
    .option("--json", "print the result as JSON")
    .action(verify);
  return binder;
}

const collect = (value: string, list: string[] = []) => [...list, value];
