import type { Command } from "commander";
import { resolveAgentId } from "./fleet/paths.js";
import { diffHarnessRecords } from "./harness/harnessRecord.js";
import { HarnessCliError, renderDiff, renderShownHarness, renderVerification, resolveHarnessRef, showHarness, verifyHarness } from "./harness/harnessCli.js";

function fail(error: unknown): void {
  if (!(error instanceof HarnessCliError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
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
    .option("--json", "print JSON (a file `amc harness diff` reads)")
    .action((opts: { agent?: string; json?: boolean }) => {
      const shown = showHarness(process.cwd(), resolveAgentId(process.cwd(), opts.agent));
      console.log(opts.json ? JSON.stringify(shown, null, 2) : renderShownHarness(shown).join("\n"));
    });
  harness.command("diff <a> <b>")
    .description("Name the parts that differ between two harness records (each a session id, a harness digest or a file)")
    .option("--json", "print JSON")
    .action(async (a: string, b: string, opts: { json?: boolean }) => {
      try {
        const [left, right] = [await resolveHarnessRef(process.cwd(), a), await resolveHarnessRef(process.cwd(), b)];
        const diff = diffHarnessRecords(left.record, right.record);
        console.log(opts.json ? JSON.stringify({ a: { label: left.label, digest: left.digest }, b: { label: right.label, digest: right.digest }, ...diff }, null, 2)
          : renderDiff(left, right, diff).join("\n"));
      } catch (error) { fail(error); }
    });
  harness.command("verify <session>")
    .description("Check a session's harness record against this workspace now and name what no longer matches")
    .option("--json", "print JSON")
    .action(async (session: string, opts: { json?: boolean }) => {
      try {
        const result = await verifyHarness(process.cwd(), session);
        console.log(opts.json ? JSON.stringify(result, null, 2) : renderVerification(result).join("\n"));
        if (!result.matches) process.exitCode = 1;
      } catch (error) { fail(error); }
    });
}
