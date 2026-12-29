import type { Command } from "commander";
import { closeSync, constants, existsSync, openSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import chalk from "chalk";
import inquirer from "inquirer";
import { promptNewSecret } from "./cli/initPassphrase.js";
import { getMode } from "./mode/mode.js";
import { MAX_SUBJECT_SEARCH_MILLISECONDS } from "./session/subjectSearchHistory.js";
import { MANUAL_CONTENT_MESSAGE, NARROW_SUBJECT_SEARCH, subjectOmissionName } from "./session/subjectSearchOmissions.js";
import { readContained } from "./utils/containedFs.js";
import { promptAborted, toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";
import { agentMarker, interactiveOperator } from "./vault/operatorContext.js";
import type { DsarCliType } from "./vault/dsarCli.js";
import { unlockVault, vaultExists, vaultStatus } from "./vault/vault.js";

const OPERATOR_ONLY = "Run this command yourself from a terminal in owner mode.";
const ACTION_FAILED = "The command could not be completed. Check the request, workspace and vault, then retry.";
const PACKAGE_DESCRIPTION = "This package is a signed index of where the identifier occurs. Use it to assemble the response. For session content, use amc session export.";
const ARGUMENT_WARNING = "A search argument is visible to other processes and can be saved in shell history. Use amc session search - to enter it privately.";
const EXCLUSION_REASONS = ["unrelated", "another-subject", "duplicate", "uncertain"] as const;
const DEADLINE_OPTION = "--deadline-ms <milliseconds>";
const DEADLINE_HELP = "Set the search time limit (default 3000 milliseconds, maximum 120000)";
type Exclusion = { hit: number; reason: typeof EXCLUSION_REASONS[number] };

class CommandRefusal extends Error {}

function parseSearchDeadline(raw?: string): number | undefined {
  if (raw === undefined) return undefined;
  const milliseconds = Number(raw);
  if (!/^\d{1,6}$/.test(raw) || milliseconds < 1 || milliseconds > MAX_SUBJECT_SEARCH_MILLISECONDS) {
    throw new CommandRefusal("Choose a search time limit from 1 to 120,000 milliseconds.");
  }
  return milliseconds;
}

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
    const message = error instanceof CommandRefusal || promptAborted(error) ? toErrorMessage(error) : ACTION_FAILED;
    if (opts.json) console.log(json({ ok: false, error: message }));
    else console.error(message);
    process.exitCode = 1;
  }
}

function signedAction<T>(opts: { json?: boolean }, action: (workspace: string) => T | Promise<T>): Promise<void> {
  return operatorAction(opts, workspace => {
    const passphrase = process.env.AMC_VAULT_PASSPHRASE;
    if (passphrase && vaultExists(workspace) && !vaultStatus(workspace).unlocked) {
      try { unlockVault(workspace, passphrase); }
      catch { throw new CommandRefusal("The vault did not open with AMC_VAULT_PASSPHRASE. Check the passphrase and try again."); }
    }
    return action(workspace);
  });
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
  dsar.command("open-access-package <file>").description("Verify and decrypt the signed index of identifier occurrences to a new private file")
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
      return { ok: true, state: "written-to-private-file", packageDescription: PACKAGE_DESCRIPTION };
    }));
}

export function registerSessionSearchCommand(session: Command): void {
  session.command("search <query>")
    .description("Search verified local session text and return references without excerpts")
    .addHelpText("after", "\nUse '-' to enter the query privately.")
    .configureOutput({ outputError: (_message, write) => write("Use amc session search <query> or enter the query privately with '-'.\n") })
    .option("--expect-monitor <fingerprint>", "Expected monitor fingerprint from outside this workspace")
    .option(DEADLINE_OPTION, DEADLINE_HELP)
    .option("--json", "Output as JSON")
    .action((query: string, opts: { json?: boolean; expectMonitor?: string; deadlineMs?: string }) => {
      if (query !== "-") console.error(ARGUMENT_WARNING);
      return operatorAction(opts, async workspace => {
        const { searchSessionSubjects } = await import("./session/sessionSubjectSearch.js");
        const deadlineMs = parseSearchDeadline(opts.deadlineMs);
        const value = query === "-" ? await promptSecret("Search text:") : query;
        const result = await searchSessionSubjects(workspace, [value], opts.expectMonitor, deadlineMs);
        if (!result.complete) process.exitCode = 1;
        const searchHint = result.contentOmissions.some(entry => entry.code === "hit-limit") ? NARROW_SUBJECT_SEARCH : undefined;
        return { ...result, searchHint };
      }, result => {
        const problem = result.historyRefusal ? oneLineText(result.historyRefusal, 512) : result.coverageFailures.length
          ? "Search coverage is incomplete. Use --json to see the details. If the search ran out of time, retry with --deadline-ms." : null;
        const quarantined = result.contentOmissions.find(entry => entry.code === "quarantined-sessions");
        const ids = result.quarantinedSessions ?? [];
        return escapeTerminalControls([
          `Scanned ${result.rowsScanned} rows in ${result.sessionsScanned} sessions. Found ${result.hits.length} references.`,
          `Checked ${result.rowsChecked} signed rows and ${result.sessionsChecked} session records.`,
          result.trustRoot === null ? "Monitor identity could not be checked." : result.trustRoot.anchored ? "Monitor fingerprint matched." : "Monitor identity is unpinned.",
          ...result.hits.map(hit => `${hit.sessionId}  ${hit.eventId}  ${hit.field}  ${hit.matchKind}`),
          ...(problem ? [problem] : []),
          ...(quarantined ? [quarantined.count === 1 ? "1 quarantined session was skipped. AMC did not search its content."
            : `${quarantined.count} quarantined sessions were skipped. AMC did not search their content.`] : []),
          ...(ids.length ? [`Quarantined session IDs ${ids.map(id => oneLineText(id)).join(", ")}`] : []),
          ...(quarantined && ids.length < quarantined.count ? ["Some quarantined session IDs were withheld."] : []),
          ...result.contentOmissions.filter(entry => entry.code !== "quarantined-sessions")
            .map(entry => `${subjectOmissionName(entry.code)} (${entry.count}) ${MANUAL_CONTENT_MESSAGE}.`),
          ...(result.searchHint === undefined ? [] : [result.searchHint]),
          "To read the lines and the names of your chats, type: amc session find <words>"
        ].join("\n"));
      });
    });
}

function registerSignedSearchCommands(dsar: Command): void {
  dsar.command("open <type>").description("Open a signed access, erasure or rectification-note request")
    .option("--identifiers <count>", "Number of identifiers to enter privately", "1").option("--json", "Output as JSON")
    .action((type: string, opts: { json?: boolean; identifiers: string }) => signedAction(opts, async workspace => {
      if (type !== "access" && type !== "erasure" && type !== "rectification-note") {
        throw new CommandRefusal("Choose access, erasure or rectification-note.");
      }
      return (await import("./vault/dsarWorkflow.js")).openSubjectRequest(workspace, type, await identifiers(opts.identifiers));
    }));
  dsar.command("search <requestId>").description("Find and sign a bounded list of evidence references")
    .option("--identifiers <count>", "Number of identifiers to enter privately", "1").option("--json", "Output as JSON")
    .option(DEADLINE_OPTION, DEADLINE_HELP)
    .action((id: string, opts: { json?: boolean; identifiers: string; deadlineMs?: string }) => signedAction(opts, async workspace => {
      const deadlineMs = parseSearchDeadline(opts.deadlineMs);
      const result = (await import("./vault/dsarWorkflow.js")).searchSubjectRequest(workspace, id, await identifiers(opts.identifiers), deadlineMs);
      if (result.search?.complete === false) process.exitCode = 1;
      return result;
    }));
  dsar.command("review <requestId>").description("Confirm the hit list after human review")
    .option("--exclude <hit:reason...>", "Exclude numbered hits using a fixed reason code").option("--json", "Output as JSON")
    .option("--acknowledge-omissions", "Record that some content needs a manual check")
    .action((id: string, opts: { json?: boolean; exclude?: string[]; acknowledgeOmissions?: boolean }) => signedAction(opts, async workspace => {
      const { reviewSubjectRequest, SubjectReviewRefusal } = await import("./vault/dsarWorkflow.js");
      const excluded = exclusions(opts.exclude ?? []);
      try {
        return opts.acknowledgeOmissions === true ? reviewSubjectRequest(workspace, id, excluded, true) : reviewSubjectRequest(workspace, id, excluded);
      } catch (error) {
        if (error instanceof SubjectReviewRefusal) throw new CommandRefusal(error.message);
        throw error;
      }
    }));
}

function registerSignedDsarCommands(dsar: Command): void {
  registerSignedSearchCommands(dsar);
  dsar.command("request-erasure-approval <requestId>")
    .description("Ask two separately signed-in reviewer accounts, neither of them the requester, to approve erasure")
    .requiredOption("--agent <id>", "Agent whose signed approval policy applies")
    .requiredOption("--session-token-file <path>", "Private token from amc approvals login").option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean; agent: string; sessionTokenFile: string }) => signedAction(opts, async workspace =>
      (await import("./vault/dsarWorkflow.js")).requestSubjectErasureApproval(workspace, id, opts.agent, opts.sessionTokenFile)));
  dsar.command("export <requestId>").description("Save a signed, encrypted index of where the identifier occurs")
    .option("--identifiers <count>", "Number of identifiers to enter privately", "1").option("--json", "Output as JSON")
    .option(DEADLINE_OPTION, DEADLINE_HELP)
    .action((id: string, opts: { json?: boolean; identifiers: string; deadlineMs?: string }) => signedAction(opts, async workspace => {
      const { exportSubjectRequest, readSubjectRequest } = await import("./vault/dsarWorkflow.js");
      const deadlineMs = parseSearchDeadline(opts.deadlineMs);
      const alreadySaved = Boolean(readSubjectRequest(workspace, id)?.access);
      const values = alreadySaved ? [] : await identifiers(opts.identifiers);
      const passphrase = alreadySaved ? "" : await promptNewSecret("Export passphrase", 16, promptSecret);
      return { ...exportSubjectRequest(workspace, id, values, passphrase, deadlineMs), packageDescription: PACKAGE_DESCRIPTION };
    }));
  dsar.command("erase <requestId>").description("Attempt the approved removals and record anything that remains")
    .option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean }) => signedAction(opts, async workspace =>
      (await import("./vault/dsarWorkflow.js")).eraseSubjectRequest(workspace, id)));
}

function registerRequestReportCommands(dsar: Command): void {
  dsar.command("rectification-note <requestId> <reason>").description("Record why a correction needs follow-up")
    .option("--json", "Output as JSON")
    .action((id: string, reason: string, opts: { json?: boolean }) => signedAction(opts, async workspace => {
      if (reason !== "subject-reported-inaccuracy" && reason !== "source-correction-requested" && reason !== "manual-follow-up") {
        throw new CommandRefusal("Choose subject-reported-inaccuracy, source-correction-requested or manual-follow-up.");
      }
      return (await import("./vault/dsarWorkflow.js")).recordSubjectRectificationNote(workspace, id, reason);
    }));
  dsar.command("close <requestId>").description("Sign a report of the recorded actions and outstanding work")
    .option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean }) => signedAction(opts, async workspace =>
      (await import("./vault/dsarWorkflow.js")).closeSubjectRequest(workspace, id)));
  dsar.command("report <requestId>").description("Read the signed request record and its current outcomes")
    .option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean }) => operatorAction(opts, async workspace =>
      (await import("./vault/dsarWorkflow.js")).readSubjectRequest(workspace, id)));
}

async function legacyAction<T>(opts: { json?: boolean }, action: () => T | Promise<T>, render: (result: T) => void): Promise<void> {
  try {
    if (getMode(process.cwd()) === "agent" || agentMarker() !== null) {
      throw new CommandRefusal("Legacy DSAR commands are available to people and owner scripts only.");
    }
    const result = await action();
    if (opts.json) console.log(json(result));
    else render(result);
  } catch (error) {
    console.error(chalk.red(escapeTerminalControls(toErrorMessage(error))));
    process.exitCode = 1;
  }
}

function registerLegacyRequestCommands(dsar: Command): void {
  dsar.command("submit").description("Submit a persistent DSAR request")
    .requiredOption("--subject <id>", "data subject identifier").option("--type <type>", "access|delete|portability", "access")
    .option("--json", "Output as JSON")
    .action((opts: { json?: boolean; subject: string; type: DsarCliType }) => legacyAction(opts, async () => {
      const { submitDsarForCli } = await import("./vault/dsarCli.js");
      return submitDsarForCli({ workspace: process.cwd(), subject: opts.subject, type: opts.type });
    }, ({ request, storePath, auditPath }) => {
      console.log(chalk.bold.green("\nDSAR request submitted"));
      console.log(chalk.gray("  Request ID:"), escapeTerminalControls(request.requestId));
      console.log(chalk.gray("  Type:"), escapeTerminalControls(request.type));
      console.log(chalk.gray("  Status:"), escapeTerminalControls(request.status));
      console.log(chalk.gray("  Store:"), escapeTerminalControls(storePath));
      console.log(chalk.gray("  Audit:"), escapeTerminalControls(auditPath));
    }));
  dsar.command("status <requestId>").description("Show a persistent DSAR request")
    .option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean }) => legacyAction(opts, async () =>
      (await import("./vault/dsarCli.js")).getDsarStatusForCli({ workspace: process.cwd(), requestId: id }), ({ request }) => {
      console.log(chalk.bold.green("\nDSAR request status"));
      console.log(chalk.gray("  Request ID:"), escapeTerminalControls(request.requestId));
      console.log(chalk.gray("  Subject:"), escapeTerminalControls(request.subject));
      console.log(chalk.gray("  Type:"), escapeTerminalControls(request.type));
      console.log(chalk.gray("  Status:"), escapeTerminalControls(request.status));
      console.log(chalk.gray("  Created:"), new Date(request.createdTs).toISOString());
      console.log(chalk.gray("  Updated:"), new Date(request.updatedTs).toISOString());
    }));
}

function registerLegacyListCommands(dsar: Command, vault: Command): void {
  dsar.command("list").description("List persistent DSAR requests")
    .option("--json", "Output as JSON")
    .action((opts: { json?: boolean }) => legacyAction(opts, async () => {
      const recorded = existsSync(join(process.cwd(), ".amc", "evidence.sqlite"));
      if (!recorded) process.stderr.write("[amc] This folder has no record, so AMC lists only the requests in its own store, not the signed ones.\n");
      const signed = recorded ? (await import("./vault/dsarRequestList.js")).listSubjectRequests(process.cwd()) : [];
      return { ...(await import("./vault/dsarCli.js")).listDsarForCli({ workspace: process.cwd() }), ...(signed.length > 0 && { signed }) };
    }, ({ requests, storePath, auditPath, signed = [] }) => {
      if (signed.length > 0) console.log(chalk.bold.green("\nSigned requests"));
      for (const { id, kind, openedTs, next } of signed)
        console.log(`  ${new Date(openedTs).toLocaleDateString("en-GB")}  ${(kind ?? "unreadable").padEnd(18)}  ${next === null ? `answered: ${id}` : `next: ${next}`}`);
      console.log(chalk.bold.green("\nDSAR requests"));
      if (requests.length === 0) {
        console.log(chalk.gray("  No DSAR requests found."));
        console.log(chalk.gray("  Store:"), escapeTerminalControls(storePath));
        return;
      }
      for (const request of requests) {
        console.log(escapeTerminalControls(`  ${request.requestId} ${request.type.padEnd(11)} ${request.status.padEnd(10)} ${request.subject}`));
      }
      console.log(chalk.gray("  Store:"), escapeTerminalControls(storePath));
      console.log(chalk.gray("  Audit:"), escapeTerminalControls(auditPath));
    }));
  vault.command("dsar-status").description("Show DSAR (Data Subject Access Request) status")
    .option("--json", "Output as JSON")
    .action((opts: { json?: boolean }) => legacyAction(opts, async () => {
      const { listDsarForCli, summarizeDsarRequests } = await import("./vault/dsarCli.js");
      const result = listDsarForCli({ workspace: process.cwd() });
      return { ...summarizeDsarRequests(result.requests), ...result };
    }, ({ pending, complete, storePath }) => {
      console.log(chalk.bold.green("\n🔒  DSAR Status"));
      console.log(chalk.gray("Pending Requests:"), pending);
      console.log(chalk.gray("Complete Requests:"), complete);
      console.log(chalk.gray("Store:"), escapeTerminalControls(storePath));
    }));
}

function registerLegacyCompletion(dsar: Command): void {
  dsar.command("complete <requestId>").description("Mark a DSAR request complete and append an audit event")
    .option("--json", "Output as JSON")
    .action((id: string, opts: { json?: boolean }) => legacyAction(opts, async () =>
      (await import("./vault/dsarCli.js")).completeDsarForCli({ workspace: process.cwd(), requestId: id }), ({ request, auditPath }) => {
      const requestId = escapeTerminalControls(request.requestId);
      if (request.status === "complete") console.log(chalk.green(`DSAR request completed: ${requestId}`));
      else {
        console.log(chalk.yellow(`DSAR request awaiting fulfilment: ${requestId}`));
        console.log(chalk.gray("  AMC recorded the request but did not access, export or erase any data."));
        console.log(chalk.gray("  Complete the data work in your systems, then record it here."));
      }
      console.log(chalk.gray("  Audit:"), escapeTerminalControls(auditPath));
    }));
}

export function registerDsarCommands(vault: Command): void {
  const dsar = vault.command("dsar").description("Persistent DSAR (Data Subject Access Request) workflow");
  registerLegacyRequestCommands(dsar);
  registerLegacyListCommands(dsar, vault);
  registerLegacyCompletion(dsar);
  registerSignedDsarCommands(dsar);
  registerRequestReportCommands(dsar);
  registerAccessPackageOpen(dsar);
}
