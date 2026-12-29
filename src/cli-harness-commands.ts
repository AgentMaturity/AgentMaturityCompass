import type { Command } from "commander";
import { openVaultForChats } from "./cli-session-list-commands.js";
import { resolveAgentId } from "./fleet/paths.js";
import { auditRepository, renderAudit } from "./harness/harnessAudit.js";
import { diffHarnessRecords } from "./harness/harnessRecord.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { HarnessCliError, pathForm, renderDiff, renderShownHarness, renderVerification, resolveHarnessRef, showHarness, verifyHarness, withRuleCoverage } from "./harness/harnessCli.js";

/** Every printed line: names, ids and paths come from files and session rows, so controls are shown as escapes. */
const print = (lines: readonly string[]): void => console.log(lines.map(escapeTerminalControls).join("\n"));

/** A refusal in words; any other error as one plain line (review M5), never a raw dump. */
function fail(error: unknown): void {
  console.error(escapeTerminalControls(error instanceof HarnessCliError ? error.message
    : `The harness record could not be read (${error instanceof Error ? error.name : "error"}). Run the command again; if it repeats, report it with this line.`));
  process.exitCode = error instanceof HarnessCliError ? error.exitCode : 1;
}

/**
 * HP-35: `amc harness show | diff | verify`, the harness record of one agent (docs/HARNESS_RECORD.md). Reading only:
 * nothing here writes evidence, trust or consent. Unrelated to `amc agent harness`, the simulated improvement loop.
 */
export function registerHarnessCommands(program: Command): void {
  const harness = program.command("harness").description("Show, compare or check the harness record: every part that shapes how an agent behaves, as digests");
  harness.command("show")
    .description("Show this workspace's harness record for an agent, as a session started now would see it")
    .option("--agent <id>", "agent identity; defaults to AMC_AGENT_ID, the current agent, then default")
    .option("--credentials-home <dir>", "the credentials home a session would use (its skills, sub-agents and MCP servers), as agent-loop takes it")
    .option("--json", "print JSON (a file `amc harness diff` reads)")
    .action((opts: { agent?: string; credentialsHome?: string; json?: boolean }) => {
      try {
        const shown = withRuleCoverage(showHarness(process.cwd(), resolveAgentId(process.cwd(), opts.agent), opts.credentialsHome === undefined ? {} : { amcHome: opts.credentialsHome }), process.cwd());
        if (opts.json) console.log(JSON.stringify(shown, null, 2)); else print(renderShownHarness(shown));
      } catch (error) { fail(error); }
    });
  harness.command("diff <a> <b>")
    .description("Name the parts that differ between two harness records (each a session id, a harness digest or a file)")
    .option("--file", "read both arguments as files written by show --json")
    .option("--json", "print JSON")
    .action(async (a: string, b: string, opts: { file?: boolean; json?: boolean }) => {
      try {
        const file = opts.file === true ? { file: true } : {};
        if (!opts.file && ![a, b].every(pathForm)) await openVaultForChats(process.cwd(), !opts.json && process.stdout.isTTY === true);
        const [left, right] = [await resolveHarnessRef(process.cwd(), a, file), await resolveHarnessRef(process.cwd(), b, file)];
        const diff = diffHarnessRecords(left.record, right.record);
        if (opts.json) console.log(JSON.stringify({ a: { label: left.label, digest: left.digest }, b: { label: right.label, digest: right.digest }, ...diff }, null, 2));
        else print(renderDiff(left, right, diff));
      } catch (error) { fail(error); }
    });
  // HL-36: reads the folder's agent setup and prints findings; changes no workspace file and runs no check command.
  harness.command("audit")
    .description("Check this folder's agent setup (instruction files, signed checks, folder trust, PROGRESS.md, docs/decisions) and print critical and recommended findings")
    .option("--model <id>", "needed for the instruction-size finding: compare the loaded instruction size with this catalogued model's context window")
    .option("--json", "print JSON (amc.harness-audit/v1)")
    .action((opts: { model?: string; json?: boolean }) => {
      const audit = auditRepository(process.cwd(), opts.model === undefined ? {} : { model: opts.model });
      if (opts.json) console.log(JSON.stringify(audit, null, 2));
      else if (audit.error !== undefined) console.error(renderAudit(audit).join("\n"));
      else print(renderAudit(audit));
      process.exitCode = audit.exitCode;
    });
  harness.command("verify <session>")
    .description("Check a session's harness record against this workspace now and name what no longer matches")
    .option("--json", "print JSON")
    .action(async (session: string, opts: { json?: boolean }) => {
      try {
        await openVaultForChats(process.cwd(), !opts.json && process.stdout.isTTY === true);
        const result = await verifyHarness(process.cwd(), session);
        if (opts.json) console.log(JSON.stringify(result, null, 2)); else print(renderVerification(result));
        if (!result.matches) process.exitCode = 1;
      } catch (error) { fail(error); }
    });
}
