import type { Command } from "commander";
import chalk from "chalk";
import { formatToolhubContextText, initToolhubConfigAsync, inspectToolhubContextForCli, verifyToolhubConfig } from "./toolhub/toolhubCli.js";
import { signToolsConfigAsync, toolsConfigPath, toolsSchemaIssue } from "./toolhub/toolhubValidators.js";
import { formatToolSchemasText, toolSchemasReport } from "./toolhub/toolSchemasCli.js";
import { ChecksWriteRefused, suggestChecks, writeSuggestedChecks, type ChecksSuggestReport, type CheckSuggestion } from "./toolhub/checkSuggestions.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/** Every printed line: paths and the bash entry's reasons come from workspace files, so controls are shown as escapes. */
const print = (lines: readonly string[]): void => console.log(lines.map(line => escapeTerminalControls(line)).join("\n"));

function renderSuggestions(report: ChecksSuggestReport): string[] {
  const out = [`Checks after edits, proposed from the files at this folder's root. Each command comes from a fixed AMC table; a package.json script is proposed only by name, and its text is shown, not used.`,
    `Tools policy: ${report.toolsFile.path} (${report.toolsFile.status === "verified" ? "signature verified" : `${report.toolsFile.status}: ${report.toolsFile.reason ?? "unknown reason"}`})`,
    `Signed checks now: ${report.currentChecks.length === 0 ? "none" : report.currentChecks.join(", ")}`,
    `Files: ${report.files.map(file => `${file.name} ${file.status}`).join(", ")}`, ""];
  for (const s of report.suggestions) {
    const script = s.source.replace("package.json scripts.", "");
    out.push(`${s.id}: ${s.command}    (from ${s.source})`);
    if (s.shownPre !== undefined) out.push(`    pre${script} script: ${s.shownPre}`);
    if (s.shownScript !== undefined) out.push(`    the script now: ${s.shownScript}`);
    if (s.shownPost !== undefined) out.push(`    post${script} script: ${s.shownPost}`);
    if (s.note !== undefined) out.push(`    ${s.note}`);
    out.push(`    preflight: ${s.preflight === null ? "not checked (no verified tools policy)" : s.preflight.ok ? s.preflight.reason : `refused: ${s.preflight.reason}`}`);
  }
  if (report.suggestions.length === 0) out.push("No check to propose.");
  for (const row of report.skipped) out.push(`Not proposed: ${row.id} from ${row.source} (that id is already used).`);
  return out;
}

/** The ids typed: `all`, or suggestion ids each once. Anything else is null. */
function chosenChecks(answer: string | null, suggestions: readonly CheckSuggestion[]): CheckSuggestion[] | null {
  const words = (answer ?? "").trim().split(/[\s,]+/).filter(Boolean);
  if (words.length === 1 && words[0] === "all") return [...suggestions];
  if (words.length === 0 || new Set(words).size !== words.length) return null;
  const picked = words.map(id => suggestions.find(s => s.id === id));
  return picked.every(s => s !== undefined) ? picked as CheckSuggestion[] : null;
}

async function writeChosenChecks(workspace: string, report: ChecksSuggestReport): Promise<void> {
  const refuse = (message: string) => { console.error(escapeTerminalControls(message)); process.exitCode = 1; };
  if (report.suggestions.length === 0) return refuse("Nothing was written.");
  const { readTypedLine } = await import("./setup/codingAdoption.js");
  const chosen = chosenChecks(await readTypedLine("Type the ids to add, separated by spaces, or all. Anything else writes nothing: "), report.suggestions);
  if (chosen === null) return refuse("Nothing was written.");
  try {
    const written = await writeSuggestedChecks(workspace, chosen);
    print([`Signed ${written.configPath} with the checks: ${written.checks.join(", ")}.`]);
  } catch (error) {
    refuse(error instanceof ChecksWriteRefused ? `${error.message} Nothing was written.`
      : `Writing the tools policy failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}.`);
  }
}

export function registerToolsCommands(program: Command): void {
  const tools = program.command("tools").description("ToolHub tools config");

  tools.command("init")
    .description("Create and sign .amc/tools.yaml")
    .action(async () => {
      const created = await initToolhubConfigAsync(process.cwd());
      console.log(chalk.green(`Tools config created: ${created.configPath}`));
      console.log(`Signature: ${created.sigPath}`);
    });

  tools.command("sign")
    .description("Validate and sign the existing reviewed tool policy without changing its grants")
    .option("--json", "Output signature metadata")
    .action(async (opts: { json?: boolean }) => {
      try {
        const workspace = process.cwd();
        const sigPath = await signToolsConfigAsync(workspace);
        if (opts.json) console.log(JSON.stringify({ ok: true, configPath: toolsConfigPath(workspace), sigPath }, null, 2));
        else console.log(chalk.green(`Reviewed tool policy signed: ${sigPath}`));
      } catch (error) {
        const issue = toolsSchemaIssue(error);
        const message = `Tool policy signing refused.${issue === null ? "" : ` The file disagrees with itself: ${issue}.`} Review the existing .amc/tools.yaml grants and local signing access, then retry tools sign.`;
        if (opts.json) console.log(JSON.stringify({ ok: false, code: "TOOLS_SIGNING_REFUSED", message }, null, 2));
        else console.error(message);
        process.exitCode = 1;
      }
    });

  tools.command("verify")
    .description("Verify tools.yaml signature")
    .action(() => {
      const verify = verifyToolhubConfig(process.cwd());
      if (verify.valid) {
        console.log(chalk.green(`Tools config signature valid: ${verify.sigPath}`));
        return;
      }
      console.log(chalk.red(`Tools config signature invalid: ${verify.reason ?? "unknown reason"}`));
      process.exit(1);
    });

  // HL-07: proposals only; a person picks them at a terminal, and nothing is ever taken from the project automatically.
  tools.command("checks").description("Checks AMC runs after a turn that changes files (tools.afterEdits.checks)")
    .command("suggest")
    .description("Propose checks from the files at this folder's root; --write adds the ones you type and signs tools.yaml")
    .option("--json", "print the proposals as JSON (amc.tools-checks-suggest/v1); nothing is written")
    .option("--write", "at a terminal, add the checks you type by id (or all) and sign .amc/tools.yaml")
    .action(async (opts: { json?: boolean; write?: boolean }) => {
      if (opts.write && (opts.json || process.stdin.isTTY !== true || process.stdout.isTTY !== true)) {
        console.error("--write asks you which checks to add, so it runs only at a terminal and without --json. Nothing was written.");
        process.exitCode = 1;
        return;
      }
      const report = suggestChecks(process.cwd());
      if (opts.json) { console.log(JSON.stringify(report, null, 2)); return; }
      print(renderSuggestions(report));
      if (opts.write) await writeChosenChecks(process.cwd(), report);
      else print(["", "Nothing was written. To add some: amc tools checks suggest --write"]);
    });

  tools.command("list")
    .description("List signed ToolHub tools grouped by provider context; --schemas prints every built-in tool's published JSON Schema and digest")
    .option("--json", "emit the complete tool context projection as JSON", false)
    .option("--schemas", "print the native built-in tools' JSON Schemas, digests and whether the signed policy grants each", false)
    .option("--tool <name>", "with --schemas: only this tool")
    .action((opts: { json?: boolean; schemas?: boolean; tool?: string }) => {
      if (opts.schemas) {
        try {
          const report = toolSchemasReport(process.cwd(), opts.tool);
          console.log(opts.json ? JSON.stringify(report, null, 2) : formatToolSchemasText(report));
        } catch (error) {
          console.error(error instanceof Error ? error.message : String(error));
          process.exitCode = 1;
        }
        return;
      }
      const projection = inspectToolhubContextForCli(process.cwd());
      console.log(opts.json ? JSON.stringify(projection, null, 2) : formatToolhubContextText(projection));
      if (projection.integrity.status !== "trusted") process.exitCode = 1;
    });
}
