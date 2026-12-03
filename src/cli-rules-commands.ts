import { resolve } from "node:path";
import type { Command } from "commander";
import { LEGEND, NOT_TRUSTED_LINE, notReadLine } from "./rules/ruleCoverage.js";
import { cut, shownSpan } from "./rules/ruleControls.js";
import { proposeRuleEntries, type RulesProposal } from "./rules/ruleProposal.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/** Every printed line: sentence text, paths and notes come from workspace files, so controls are shown as escapes. */
const print = (lines: readonly string[]): void => console.log(lines.map(line => escapeTerminalControls(line)).join("\n"));
const READ_NOT_UNDERSTOOD = "AMC read these commands from code spans. It did not understand the sentences around them. Before you use the entry, check for each pattern that its sentence forbids the command.";
const PATTERN_LINE = "Each deny pattern is `^`, the words of the command, then `(\\s|$)`: it matches a command line that starts with those words. A pattern on `bash` does not change what another listed tool can run.";
const ESCAPE_NOTE = "The entry holds a control or bidirectional character, shown here as an escape. Copy the entry from `amc rules propose --json` (the field entry.yaml) instead.";
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function renderProposal(proposal: RulesProposal): string[] {
  const out = ["Deny patterns for commands read from instruction files (nothing is written)",
    `Tools policy: ${proposal.toolsFile.path}, signature verified, digest ${proposal.toolsFile.digestSha256?.slice(0, 16) ?? "unknown"}`, LEGEND];
  if (!proposal.folderTrusted) out.push(NOT_TRUSTED_LINE);
  for (const file of proposal.omitted) out.push(notReadLine(file));
  out.push("");
  if (proposal.sentences.some(sentence => sentence.kind === "command")) out.push(READ_NOT_UNDERSTOOD, "");
  for (const sentence of proposal.sentences) {
    out.push(`${cut(`${sentence.file}:${sentence.line}`, 200)}  ${sentence.id}  ${sentence.text.replace(/[\r\n]+/g, " ")}`);
    // Each pattern stands beside the command it was made from, under the sentence it was read from. A command with a
    // pattern is at most 256 printable characters with no secret, so it is printed whole.
    sentence.targets.forEach((target, index) => {
      const pattern = sentence.patterns[index] ?? null;
      out.push(pattern === null ? `    ${sentence.kind} ${shownSpan(target)}` : `    ${sentence.kind} \`${target}\`  deny pattern ${pattern}`);
    });
    for (const reason of sentence.reasons) out.push(`    ${reason}`);
  }
  if (proposal.sentences.length === 0) out.push("No sentence here gets a proposal.");
  const n = proposal.notHandled, c = n.notChecked;
  out.push("", `Not proposed here: ${plural(n.refused, "sentence whose commands and hosts are", "sentences whose commands and hosts are")} all refused already, `
    + `${n.setAsideWord} with one of the set-aside words (production, staging, live, once, approved by and others), `
    + `${c.no_target + c.not_prohibition + c.path + c.condition} not checked (${c.no_target} with no command or host read, `
    + `${c.not_prohibition} whose first rule word is not never, do not, don't, must not or mustn't, ${c.path} with a path, ${c.condition} with one of the condition words; `
    + `the legend above says which code spans are read).`);
  if (n.overCap > 0) out.push(`${plural(n.overCap, "more sentence", "more sentences")} can get a proposal after you sign this entry; run amc rules propose again.`);
  if (proposal.entry !== null) {
    out.push("", PATTERN_LINE, `Replace the first \`bash\` entry under tools.allowedTools in ${proposal.toolsFile.path} with this one. It keeps the fields of your entry and adds ${plural(proposal.entry.addedPatterns.length, "deny pattern", "deny patterns")}:`, "");
    for (const line of proposal.entry.yaml.trimEnd().split("\n")) out.push(`    ${line}`);
    if (proposal.entry.noteKept) out.push("", "Your bash entry already has a why or a source; both are kept as they are, and the sentence ids are not added to it.");
    if (escapeTerminalControls(proposal.entry.yaml) !== proposal.entry.yaml) out.push("", ESCAPE_NOTE);
    out.push("", "Then:", "  1. amc tools sign", "  2. amc shield scan-config    (it checks the signed file and prints REFUSED or NOT REFUSED for each command)",
      `This proposal was built from the tools policy with digest ${proposal.toolsFile.digestSha256?.slice(0, 16) ?? "unknown"}; if that file has changed since, run amc rules propose again.`);
  }
  return out;
}

/** HL-03: `amc rules propose [dir]`. Prints an entry to review and sign; never writes, signs or applies anything. */
export function registerRulesCommands(program: Command): void {
  const rules = program.command("rules").description("Turn commands read from instruction files into deny patterns a person reviews and signs");
  rules.command("propose [dir]")
    .description("Print deny patterns for the native bash entry for commands read from instruction files that it runs today (nothing is written)")
    .option("--json", "print JSON (amc.rules-propose/v1)")
    .action((dir: string | undefined, opts: { json?: boolean }) => {
      let proposal: RulesProposal;
      try {
        proposal = proposeRuleEntries(resolve(dir ?? process.cwd()));
      } catch (error) {
        const reason = escapeTerminalControls((error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/g, " ").slice(0, 200));
        if (opts.json) console.log(JSON.stringify({ schemaVersion: "amc.rules-propose/v1", status: "error", reason }, null, 2));
        else console.error(`The instruction files could not be read: ${reason}`);
        process.exitCode = 1;
        return;
      }
      if (proposal.status !== "assessed") process.exitCode = 1;
      if (opts.json) console.log(JSON.stringify(proposal, null, 2));
      else if (proposal.status !== "assessed") print([`Not assessed: ${cut((proposal.reason ?? "").replace(/[\r\n]+/g, " "), 160)}. Sign the tools policy (amc tools sign), then run amc rules propose again.`]);
      else print(renderProposal(proposal));
    });
}
