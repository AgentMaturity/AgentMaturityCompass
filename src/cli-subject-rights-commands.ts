import type { Command } from "commander";
import { closeSync, constants, openSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import inquirer from "inquirer";
import { promptNewSecret } from "./cli/initPassphrase.js";
import { readContained } from "./utils/containedFs.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { interactiveOperator } from "./vault/operatorContext.js";
import type { DsarCliType } from "./vault/dsarCli.js";
import type { DsarRequest } from "./vault/dsarAutopilot.js";

const OPERATOR_ONLY = "Run this command yourself from a terminal in owner mode.";
const ACTION_FAILED = "The command could not be completed. Check the request, workspace and vault, then retry.";
const EXCLUSION_REASONS = ["unrelated", "another-subject", "duplicate", "uncertain"] as const;
type Exclusion = { hit: number; reason: typeof EXCLUSION_REASONS[number] };

class CommandRefusal extends Error {}

function json(out: unknown): string {
  return escapeTerminalControls(JSON.stringify(out, null, 2));
}

async function operatorAction<T>(
  opts: { json?: boolean }, action: (workspace: string) => T | Promise<T>, render: (out: T) => string = json
): Promise<void> {
  try {
    const workspace = process.cwd();
    if (!interactiveOperator({ workspace }).ok) throw new CommandRefusal(OPERATOR_ONLY);
    const out = await action(workspace);
    console.log(opts.json ? json(out) : render(out));
  } catch (error) {
    const message = error instanceof CommandRefusal ? error.message : ACTION_FAILED;
    if (opts.json) console.log(json({ ok: false, error: message }));
    else console.error(message);
    process.exitCode = 1;
  }
}

function promptSecret(message: string, validate?: (value: string) => true | string): Promise<string> {
  const prompt = inquirer.createPromptModule({ input: process.stdin, output: process.stderr });
  return prompt<{ value: string }>([{ type: "password", name: "value", message, mask: "", ...(validate ? { validate } : {}) }])
    .then(answer => answer.value);
}

async function identifiers(rawCount: string): Promise<string[]> {
  if (!/^[1-8]$/.test(rawCount)) throw new CommandRefusal("Choose an identifier count from 1 to 8.");
  const values: string[] = [];
  for (let i = 1; i <= Number(rawCount); i++) values.push(await promptSecret(`Subject identifier ${i}:`));
  return values;
}

function exclusions(values: readonly string[]): Exclusion[] {
  return values.map(value => {
    const [hit, reason, ...extra] = value.split(":");
    const code = EXCLUSION_REASONS.find(candidate => candidate === reason);
    if (!hit || !/^[0-9]{1,4}$/.test(hit) || !code || extra.length) {
      throw new CommandRefusal(`Each exclusion needs a hit number and one of ${EXCLUSION_REASONS.join(", ")}.`);
    }
    return { hit: Number(hit), reason: code };
  });
}

function readPrivateInput(path: string, maxBytes: number): Buffer {
  const absolute = resolve(path);
  return readContained(realpathSync(dirname(absolute)), basename(absolute), maxBytes);
}

function registerAccessPackageOpen(dsar: Command): void {
  dsar.command("open-access-package <file>").description("Verify and decrypt an access package to a new private file")
    .requiredOption("--public-key <file>", "Trusted artifact-seal public key from the sender")
    .requiredOption("--out <file>", "New private output file").option("--json", "Output status as JSON")
    .action((file: string, opts: { json?: boolean; publicKey: string; out: string }) => operatorAction(opts, async workspace => {
      const { openSubjectAccessPackage } = await import("./vault/dsarWorkflow.js");
      const pack = JSON.parse(readPrivateInput(file, 512 * 1024).toString("utf8")) as Parameters<typeof openSubjectAccessPackage>[1];
      const pem = readPrivateInput(opts.publicKey, 4096).toString("utf8");
      const data = openSubjectAccessPackage(workspace, pack, await promptSecret("Export passphrase:"), pem);
      const output = resolve(opts.out);
      const target = join(realpathSync(dirname(output)), basename(output));
      const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { writeFileSync(fd, `${JSON.stringify(data, null, 2)}\n`); }
      finally { closeSync(fd); }
      return { ok: true, state: "written-to-private-file" };
    }));
}

export function registerSessionSearchCommand(session: Command): void {
  session.command("search <query>")
    .description("Search verified local session text and return references without excerpts")
    .addHelpText("after", "\nUse '-' to enter the query privately.")
    .configureOutput({ outputError: (_message, write) => write("Use amc session search <query> or enter the query privately with '-'.\n") })
    .option("--expect-monitor <fingerprint>", "Expected monitor fingerprint from outside this workspace")
    .option("--json", "Output as JSON")
    .action((query: string, opts: { json?: boolean; expectMonitor?: string }) => operatorAction(opts, async workspace => {
      const { searchSessionSubjects } = await import("./session/sessionSubjectSearch.js");
      const value = query === "-" ? await promptSecret("Search text:") : query;
      const result = await searchSessionSubjects(workspace, [value], opts.expectMonitor);
      if (!result.complete) process.exitCode = 1;
      return result;
    }, result => escapeTerminalControls([
      `Scanned ${result.rowsScanned} rows in ${result.sessionsScanned} sessions. Found ${result.hits.length} references.`,
      result.trustRoot?.anchored ? "Monitor fingerprint matched." : "Monitor identity is unpinned.",
      ...result.hits.map(hit => `${hit.sessionId}  ${hit.eventId}  ${hit.field}  ${hit.matchKind}`),
      ...(result.complete ? [] : ["Search coverage is incomplete. Use --json to see the coverage details."])
    ].join("\n"))));
}

function registerSignedDsarCommands(dsar: Command): void {
  dsar.command("open <type>").description("Open a signed access, erasure or rectification-note request")
    .option("--identifiers <count>", "Number of identifiers to enter privately", "1").option("--json", "Output as JSON")
    .action((type: string, opts: { json?: boolean; identifiers: string }) => operatorAction(opts, async workspace => {
      if (type !== "access" && type !== "erasure" && type !== "rectification-note") {
        throw new CommandRefusal("Choose access, erasure or rectification-note.");
      }
      return (await import("./vault/dsarWorkflow.js")).openSubjectRequest(workspace, type, await identifiers(opts.identifiers));
    }));
  dsar.command("search <requestId>").description("Find and sign a bounded list of evidence references")
    .option("--identifiers <count>", "Number of identifiers to enter privately", "1").option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean; identifiers: string }) => operatorAction(opts, async workspace =>
      (await import("./vault/dsarWorkflow.js")).searchSubjectRequest(workspace, id, await identifiers(opts.identifiers))));
  dsar.command("review <requestId>").description("Confirm the hit list after human review")
    .option("--exclude <hit:reason...>", "Exclude numbered hits using a fixed reason code").option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean; exclude?: string[] }) => operatorAction(opts, async workspace =>
      (await import("./vault/dsarWorkflow.js")).reviewSubjectRequest(workspace, id, exclusions(opts.exclude ?? []))));
  dsar.command("request-erasure-approval <requestId>").description("Ask two distinct people to approve the reviewed evidence")
    .requiredOption("--agent <id>", "Agent whose signed approval policy applies").option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean; agent: string }) => operatorAction(opts, async workspace =>
      (await import("./vault/dsarWorkflow.js")).requestSubjectErasureApproval(workspace, id, opts.agent)));
  dsar.command("export <requestId>").description("Create and save a signed, passphrase-encrypted access package")
    .option("--identifiers <count>", "Number of identifiers to enter privately", "1").option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean; identifiers: string }) => operatorAction(opts, async workspace => {
      const { exportSubjectRequest, readSubjectRequest } = await import("./vault/dsarWorkflow.js");
      const alreadySaved = Boolean(readSubjectRequest(workspace, id)?.access);
      const values = alreadySaved ? [] : await identifiers(opts.identifiers);
      const passphrase = alreadySaved ? "" : await promptNewSecret("Export passphrase", 16, promptSecret);
      return exportSubjectRequest(workspace, id, values, passphrase);
    }));
  dsar.command("erase <requestId>").description("Attempt the approved removals and record anything that remains")
    .option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean }) => operatorAction(opts, async workspace =>
      (await import("./vault/dsarWorkflow.js")).eraseSubjectRequest(workspace, id)));
}

function registerRequestReportCommands(dsar: Command): void {
  dsar.command("rectification-note <requestId> <reason>").description("Record why a correction needs follow-up")
    .option("--json", "Output as JSON")
    .action((id: string, reason: string, opts: { json?: boolean }) => operatorAction(opts, async workspace => {
      if (reason !== "subject-reported-inaccuracy" && reason !== "source-correction-requested" && reason !== "manual-follow-up") {
        throw new CommandRefusal("Choose subject-reported-inaccuracy, source-correction-requested or manual-follow-up.");
      }
      return (await import("./vault/dsarWorkflow.js")).recordSubjectRectificationNote(workspace, id, reason);
    }));
  dsar.command("close <requestId>").description("Sign a report of the recorded actions and outstanding work")
    .option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean }) => operatorAction(opts, async workspace =>
      (await import("./vault/dsarWorkflow.js")).closeSubjectRequest(workspace, id)));
  dsar.command("report <requestId>").description("Read the signed request record and its current outcomes")
    .option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean }) => operatorAction(opts, async workspace =>
      (await import("./vault/dsarWorkflow.js")).readSubjectRequest(workspace, id)));
}

/** Keep legacy request tracking available to its existing users without returning subjects. */
function legacyRequest(request: DsarRequest) {
  const { subject: _subject, ...report } = request;
  return report;
}

function registerLegacyDsarCommands(dsar: Command, vault: Command): void {
  dsar.command("submit").description("Submit a legacy request for manual handling")
    .requiredOption("--subject <id>", "Legacy data subject identifier").option("--type <type>", "access|delete|portability", "access")
    .option("--json", "Output as JSON")
    .action((opts: { json?: boolean; subject: string; type: DsarCliType }) => operatorAction(opts, async workspace => {
      const { submitDsarForCli } = await import("./vault/dsarCli.js");
      const out = submitDsarForCli({ workspace, subject: opts.subject, type: opts.type });
      return { ...out, request: legacyRequest(out.request) };
    }));
  dsar.command("status <requestId>").description("Show a legacy request")
    .option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean }) => operatorAction(opts, async workspace => {
      const out = (await import("./vault/dsarCli.js")).getDsarStatusForCli({ workspace, requestId: id });
      return { ...out, request: legacyRequest(out.request) };
    }));
  dsar.command("complete <requestId>").description("Mark a legacy request as awaiting manual work")
    .option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean }) => operatorAction(opts, async workspace => {
      const out = await (await import("./vault/dsarCli.js")).completeDsarForCli({ workspace, requestId: id });
      return { ...out, request: legacyRequest(out.request) };
    }));
  registerLegacyList(dsar, "list", false);
  registerLegacyList(vault, "dsar-status", true);
}

function registerLegacyList(parent: Command, name: string, includeSummary: boolean): void {
  parent.command(name).description("List legacy requests by ID and state")
    .option("--json", "Output as JSON")
    .action((opts: { json?: boolean }) => operatorAction(opts, async workspace => {
      const { listDsarForCli, summarizeDsarRequests } = await import("./vault/dsarCli.js");
      const out = listDsarForCli({ workspace });
      return { ...(includeSummary ? summarizeDsarRequests(out.requests) : {}), ...out, requests: out.requests.map(legacyRequest) };
    }));
}

export function registerDsarCommands(vault: Command): void {
  const dsar = vault.command("dsar").description("Handle data subject requests");
  dsar.configureOutput({ outputError: (_message, write) => write("Check the command and arguments with amc vault dsar --help.\n") });
  registerLegacyDsarCommands(dsar, vault);
  registerSignedDsarCommands(dsar);
  registerRequestReportCommands(dsar);
  registerAccessPackageOpen(dsar);
}
