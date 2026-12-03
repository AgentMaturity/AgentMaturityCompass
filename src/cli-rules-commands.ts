import { resolve } from "node:path";
import type { Command } from "commander";
import { LEGEND, NOT_TRUSTED_LINE } from "./rules/ruleCoverage.js";
import { PATH_NOTE } from "./rules/ruleControls.js";
import { proposeRuleEntries, type RulesProposal } from "./rules/ruleProposal.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/** Every printed line: rule text, paths and notes come from workspace files, so controls are shown as escapes. */
const print = (lines: readonly string[]): void => console.log(lines.map(line => escapeTerminalControls(line)).join("\n"));
const LABEL: Readonly<Record<string, string>> = { would_be_backed: "WOULD BE BACKED", still_advisory: "STILL ADVISORY ", not_proposed: "NOT PROPOSED   " };
const CEILINGS = "A run in Code Mode, a run that opts in to an unconfined shell, and a tool from an MCP server are not covered by these answers.";
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function renderProposal(proposal: RulesProposal): string[] {
  const out = ["Proposals for rules in instruction files (nothing is written)",
    `Tools policy: ${proposal.toolsFile.path}, signature verified, digest ${proposal.toolsFile.digestSha256?.slice(0, 16) ?? "unknown"}`, LEGEND];
  if (!proposal.folderTrusted) out.push(NOT_TRUSTED_LINE);
  out.push("");
  for (const rule of proposal.rules) {
    out.push(`${LABEL[rule.result]}  ${rule.id}  ${`${rule.file}:${rule.line}`.slice(0, 200)}  ${rule.text.replace(/[\r\n]+/g, " ")}`);
    for (const reason of rule.reasons) out.push(`    ${reason.slice(0, 400)}`);
  }
  if (proposal.rules.length === 0) out.push("No rule here can be proposed.");
  const n = proposal.notHandled;
  out.push("", `Not proposed here: ${n.backed} already backed, ${n.notCheckable} not checkable, ${n.needsJudgment} need judgment, `
    + `${n.conditional} have a condition, ${n.pathRules} about a path (${PATH_NOTE}), `
    + `${n.noReading} have no command or host reading (the legend above says how a rule must be written to be read).`);
  if (n.overCap > 0) out.push(`${plural(n.overCap, "more rule can", "more rules can")} be proposed after you sign this entry; run amc rules propose again.`);
  if (proposal.entry !== null) {
    out.push("", `Replace the first \`bash\` entry under tools.allowedTools in ${proposal.toolsFile.path} with this one. It keeps the fields of your entry and adds ${plural(proposal.entry.addedPatterns.length, "deny pattern", "deny patterns")}:`, "");
    for (const line of proposal.entry.yaml.trimEnd().split("\n")) out.push(`    ${line}`);
    if (proposal.entry.noteKept) out.push("", "Your bash entry already has a why or a source; both are kept as they are, and the rule ids are not added to it.");
    out.push("", "Then:", "  1. amc tools sign", "  2. amc shield scan-config    (each rule marked WOULD BE BACKED should then read BACKED)",
      `This proposal was built from the tools policy with digest ${proposal.toolsFile.digestSha256?.slice(0, 16) ?? "unknown"}; if that file has changed since, run amc rules propose again.`);
  }
  return [...out, CEILINGS];
}

/** HL-03: `amc rules propose [dir]`. Prints an entry to review and sign; never writes, signs or applies anything. */
export function registerRulesCommands(program: Command): void {
  const rules = program.command("rules").description("Turn the rules written in instruction files into checks a person reviews and signs");
  rules.command("propose [dir]")
    .description("Print deny patterns for the native bash entry that would back advisory command rules (nothing is written)")
    .option("--json", "print JSON (amc.rules-propose/v1)")
    .action((dir: string | undefined, opts: { json?: boolean }) => {
      let proposal: RulesProposal;
      try {
        proposal = proposeRuleEntries(resolve(dir ?? process.cwd()));
      } catch (error) {
        const reason = escapeTerminalControls((error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/g, " ").slice(0, 200));
        if (opts.json) console.log(JSON.stringify({ schemaVersion: "amc.rules-propose/v1", status: "error", reason }, null, 2));
        else console.error(`Rules could not be read: ${reason}`);
        process.exitCode = 1;
        return;
      }
      if (proposal.status !== "assessed") process.exitCode = 1;
      if (opts.json) console.log(JSON.stringify(proposal, null, 2));
      else if (proposal.status !== "assessed") print([`Not assessed: ${(proposal.reason ?? "").replace(/[\r\n]+/g, " ").slice(0, 160)}. Sign the tools policy (amc tools sign), then run amc rules propose again.`]);
      else print(renderProposal(proposal));
    });
}
