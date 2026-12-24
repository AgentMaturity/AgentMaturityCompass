import type { Command } from "commander";
import { providerFamily, runCrossVendorReview, type CrossVendorReviewResult, type Reviewer, type ReviewSubject } from "../../eval/crossVendorReview.js";
import { escapeTerminalControls, oneLineText } from "../../utils/terminalEscape.js";
import { AcpDelegateRefused, presentDelegateResult, runAcpDelegate } from "./acpDelegateClient.js";
import { openAuditLog } from "./auditLog.js";
import { loadVerifiedHosts, signHostsConfig } from "./hostsConfig.js";

/**
 * HP-26 commands, registered from `registerAcpCommands` (and onto the existing `eval` group) so the main CLI file does
 * not grow: `amc acp sign-hosts`, `amc acp delegate <id>` and `amc eval cross-review`. Text a delegate or a reviewer
 * wrote is escaped before it reaches the terminal.
 */

const say = (text: string): void => { process.stdout.write(`${escapeTerminalControls(text)}\n`); };
const fail = (message: string): void => { process.stderr.write(`${escapeTerminalControls(message)}\n`); process.exitCode = 1; };

function registerSignHosts(acp: Command): void {
  acp.command("sign-hosts")
    .description("Review the program of each ACP delegate in .amc/hosts.yaml, pin it, and sign the file")
    .option("--allow-unpinned", "accept delegates started through a launcher AMC cannot pin (npx, uvx, a shell script)")
    .option("--json", "print the review as JSON")
    .action(async (opts: { allowUnpinned?: boolean; json?: boolean }) => {
      try {
        const signed = await signHostsConfig(process.cwd(), opts.allowUnpinned === true);
        if (opts.json) { say(JSON.stringify(signed, null, 2)); return; }
        for (const line of signed.lines) {
          say(`${line.id}: ${[line.command, ...line.args].join(" ")}`);
          say(`  program: ${line.pin}; vendor: ${line.vendor ?? "not declared"}`);
        }
        say(`Signed ${signed.path} (sha256 ${signed.digest.slice(0, 12)}). Delegates start only from this reviewed file.`);
      } catch (error) { fail(`amc acp sign-hosts: ${error instanceof Error ? error.message : String(error)}`); }
    });
}

function registerDelegate(acp: Command): void {
  acp.command("delegate <id>")
    .description("Hand one prompt to an ACP delegate from the signed .amc/hosts.yaml and print its reply (untrusted text)")
    .requiredOption("--prompt <text>", "the whole task for the delegate; it sees nothing else")
    .option("--json", "print the result as JSON")
    .action(async (id: string, opts: { prompt: string; json?: boolean }) => {
      const workspace = process.cwd();
      const hosts = loadVerifiedHosts(workspace);
      if (!hosts.ok) { fail(`amc acp delegate: ${hosts.reason}`); return; }
      const delegate = hosts.config.hosts.delegates.find(candidate => candidate.id === id);
      if (delegate === undefined) { fail(`amc acp delegate: no delegate named ${JSON.stringify(id)} in .amc/hosts.yaml`); return; }
      const log = openAuditLog(workspace, "amc-acp-delegate");
      const controller = new AbortController();
      const stop = (): void => controller.abort();
      process.once("SIGINT", stop);
      try {
        // A one-off run has no approval gate, so every permission request is answered no and no file or terminal
        // access is offered; the tool path (acp_delegate) is the one that can ask a person.
        const result = await runAcpDelegate({ workspace, hostsDigest: hosts.digest, delegate, prompt: opts.prompt, signal: controller.signal,
          hooks: { record: row => log.append(row) } });
        const shown = presentDelegateResult(delegate.id, result);
        if (opts.json) say(JSON.stringify({ delegate: delegate.id, stopReason: result.stopReason, droppedBytes: result.droppedBytes, findings: shown.findings, output: shown.output }, null, 2));
        else say(shown.output);
        if (result.stopReason !== "end_turn") process.exitCode = 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof AcpDelegateRefused) log.append({ auditType: "ACP_DELEGATE_REFUSED", delegateId: delegate.id, reason: message });
        fail(`amc acp delegate: ${message}`);
      } finally {
        process.removeListener("SIGINT", stop);
        log.close();
      }
    });
}

function reviewerFrom(opts: { reviewer: string; reviewerModel?: string; reviewerBaseUrl?: string; reviewerCredential?: string }): Reviewer {
  if (opts.reviewer.startsWith("acp:")) return { kind: "acp", delegateId: opts.reviewer.slice(4) };
  return { kind: "native", selection: { providerId: opts.reviewer, ...(opts.reviewerModel === undefined ? {} : { model: opts.reviewerModel }),
    ...(opts.reviewerBaseUrl === undefined ? {} : { baseUrl: opts.reviewerBaseUrl }), ...(opts.reviewerCredential === undefined ? {} : { credential: opts.reviewerCredential }) } };
}

interface CrossReviewOptions {
  session?: string; diff?: string; authorProvider?: string; authorModel?: string;
  reviewer: string; reviewerModel?: string; reviewerBaseUrl?: string; reviewerCredential?: string; json?: boolean;
}

function registerCrossReview(program: Command): void {
  const evalGroup = program.commands.find(command => command.name() === "eval") ?? program.command("eval").description("Eval interop import and coverage status");
  evalGroup.command("cross-review")
    .description("Review a session's final reply or a diff with a model from another vendor; advice only, it never approves anything")
    .option("--session <id>", "review this native session's final reply; its author routes come from its recorded request rows")
    .option("--diff <file>", "review this diff file instead; name its author with --author-provider")
    .option("--author-provider <id>", "with --diff: the provider route that wrote the diff (recorded as declared, not proven)")
    .option("--author-model <model>", "with --diff: the model that wrote it")
    .requiredOption("--reviewer <route>", "a provider route (anthropic, openai, gemini, ...) or acp:<delegate id> from .amc/hosts.yaml")
    .option("--reviewer-model <model>", "the reviewer's model")
    .option("--reviewer-base-url <url>", "the reviewer route's base URL")
    .option("--reviewer-credential <ref>", "the reviewer route's credential reference")
    .option("--json", "print the result as JSON")
    .action(async (opts: CrossReviewOptions) => {
      if ((opts.session === undefined) === (opts.diff === undefined)) { fail("amc eval cross-review: give exactly one of --session or --diff"); return; }
      if (opts.diff !== undefined && opts.authorProvider === undefined) { fail("amc eval cross-review: --diff needs --author-provider, the route that wrote it"); return; }
      const subject: ReviewSubject = opts.session !== undefined ? { kind: "final-output", sessionId: opts.session }
        : { kind: "diff", path: opts.diff!, author: { providerId: opts.authorProvider!, model: opts.authorModel ?? null, family: providerFamily(opts.authorProvider!), source: "declared" } };
      try {
        const result = await runCrossVendorReview({ workspace: process.cwd(), subject, reviewer: reviewerFrom(opts) });
        if (opts.json) { say(JSON.stringify(result, null, 2)); }
        else if (result.recorded === "refused") say(`Not recorded as a cross-vendor review: ${result.reason}. The refusal was recorded.`);
        else sayReview(result);
        // No readable verdict means the review did not happen: never a success a script could take for a passed review.
        if (result.recorded === "refused" || result.verdict === "no-verdict") process.exitCode = 1;
      } catch (error) { fail(`amc eval cross-review: ${error instanceof Error ? error.message : String(error)}`); }
    });
}

const REVIEW_SAYS: Readonly<Record<string, string>> = Object.freeze({ finding: "the reviewer flagged something for a person to look at", "no-finding": "the reviewer flagged nothing",
  unsure: "the reviewer could not tell", "no-verdict": "the reviewer gave no readable verdict, so this counts as not reviewed" });

/** The summary line, then each kept finding (reviewer text, so one escaped line each), then how many were dropped. */
function sayReview(result: CrossVendorReviewResult): void {
  say(`Cross-vendor review recorded: ${REVIEW_SAYS[result.verdict ?? "no-verdict"]}. This is advice; it approves nothing.`);
  if (result.characters !== undefined && result.characters.read < result.characters.total) {
    say(`The reviewer read the first ${result.characters.read.toLocaleString("en-US")} of ${result.characters.total.toLocaleString("en-US")} characters. amc review reads a longer change in parts.`);
  }
  for (const finding of result.findings) say(`  line ${finding.line} (${finding.severity}): ${oneLineText(finding.description, 500)} Quote: "${oneLineText(finding.quote, 300)}"`);
  if (result.findingsDropped > 0) say(`  Dropped ${result.findingsDropped} finding${result.findingsDropped === 1 ? "" : "s"}: malformed, past the eighth, or quoting text not on the line named.`);
}

/** Called from registerAcpCommands with the `acp` command it built. */
export function registerAcpHostCommands(program: Command, acp: Command): void {
  registerSignHosts(acp);
  registerDelegate(acp);
  registerCrossReview(program);
}
