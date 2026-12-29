import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import inquirer from "inquirer";
import { RulesConflict } from "./governor/workingRules.js";
import { LEGEND, NOT_TRUSTED_LINE, notReadLine } from "./rules/ruleCoverage.js";
import { PROPOSE_CAP, proposeRuleEntries, type RulesProposal } from "./rules/ruleProposal.js";
import { cut, redacted, shownSpan } from "./rules/ruleControls.js";
import { ListRefusal } from "./rules/listChange.js";
import { resolveAgentId } from "./fleet/paths.js";
import { editFolders } from "./rules/openFolders.js";
import { broughtChange, rulesAt } from "./rules/ruleImport.js";
import { rulesView } from "./rules/listView.js";
import { askBeforeSigning } from "./vault/operatorContext.js";
import { changeFor, type AskPerson, NOT_SIGNED, personRefusal, RULE_WORDS, showLines, signChange, tryLines, updateRules, type RuleChange } from "./rules/rulesCli.js";
import { tryCall } from "./rules/tryCall.js";
import { updateBeforeSigning } from "./setup/updateNotice.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { unlockWithPassphraseFile } from "./vault/passphraseFile.js";
import { unlockWithRememberedPassphrase } from "./vault/passphraseStore.js";
import { isVaultLockedError, VAULT_LOCKED_MESSAGE } from "./vault/vaultLockedError.js";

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
  // Counts only: the JSON (notHandled) and each sentence's own line in amc shield scan-config carry the reasons.
  const n = proposal.notHandled, c = n.notChecked, notPrinted = n.refused + n.setAsideWord + c.no_target + c.not_prohibition + c.path + c.condition + n.overCap;
  out.push("", `Not printed here: ${plural(notPrinted, "listed sentence", "listed sentences")}${n.overCap > 0 ? `, ${n.overCap} of them over the limit of ${PROPOSE_CAP} proposals in one run` : ""}.`);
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

type Json = { json?: boolean };
/** No text of the list that looks like a key reaches the output. */
const json = (value: unknown): string => JSON.stringify(value, (_key, one: unknown) => typeof one === "string" ? redacted(one) : one, 2);

/** Runs one command in this folder. What went wrong goes to stderr, with --json as JSON to stdout. */
async function answer(options: Json, work: (workspace: string) => string | Promise<string>): Promise<void> {
  const workspace = process.cwd();
  try {
    if (!existsSync(join(workspace, ".amc"))) throw new ListRefusal("NOT_POSSIBLE", "AMC is not set up in this folder. Go to your workspace, or start here with: amc");
    console.log(escapeTerminalControls(await work(workspace)));
  } catch (error) {
    const message = isVaultLockedError(error) ? VAULT_LOCKED_MESSAGE : toErrorMessage(error);
    if (options.json) console.log(json({ ok: false, code: error instanceof ListRefusal || error instanceof RulesConflict ? error.code : "RULES_FAILED", message }));
    else console.error(escapeTerminalControls(message));
    process.exitCode = 1;
  }
}

const BROUGHT = { never: "Never runs", always: "Always asks", closed: "Closes" } as const;
/** The words go to stderr, so that --json stays alone on stdout. */
const say = (text: string): void => { process.stderr.write(`${escapeTerminalControls(text)}\n`); };
const ask: AskPerson = async (message) => {
  const prompt = inquirer.createPromptModule({ input: process.stdin, output: process.stderr });
  return (await prompt<{ yes: boolean }>([{ type: "confirm", name: "yes", default: false, message: escapeTerminalControls(message) }])).yes === true;
};

/** One change: what it does, then the questions, then the signature. `path`: the command, which needs the keys only when there is something to sign. Null: the person chose nothing. */
export const signInTerminal = (options: Json, path: string, asked: (workspace: string, ask: AskPerson) => Promise<Parameters<typeof signChange>[1] | null>): Promise<void> => answer(options, async (workspace) => {
  const refusal = personRefusal(workspace);
  if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", refusal);
  const chosen = await asked(workspace, ask), signed = chosen === null ? null : await signChange(workspace, chosen, say, ask, () => askBeforeSigning(workspace, path, NOT_SIGNED));
  if (signed === null) { process.exitCode = 1; return options.json ? json({ ok: false, code: "NOT_SIGNED", message: NOT_SIGNED }) : NOT_SIGNED; }
  return options.json ? json({ ok: true, ...signed }) : "AMC signed the change. See the rules: amc rules show";
});
const change = (options: Json, name: string, asked: () => RuleChange): Promise<void> => signInTerminal(options, `rules ${name}`, async (workspace) => changeFor(workspace, asked()));

/** `amc rules show`, `try`, `never`, `only`, `ask`, `allow` and `remove`: the page What an AI may do, in a terminal. */
function registerRuleChanges(rules: Command): void {
  const words = (name: string, says: string): Command => rules.command(`${name} <command...>`).description(says).option("--json", "JSON output").allowUnknownOption();
  rules.command("show").description("Show what an AI may do in this folder").option("--json", "JSON output")
    .action((options: Json) => answer(options, (workspace) => options.json ? json(rulesView(workspace)) : showLines(workspace).join("\n")));
  rules.command("update").description("Review and sign the working rules for this folder")
    .option("--back", "review and restore the earlier rules").option("--yes <digest>", "sign exactly the change you reviewed").option("--json", "JSON output")
    .action((options: Json & { back?: boolean; yes?: string }) => answer(options, async workspace => {
      const { message, change, code } = await updateRules(workspace, { ...options, say, ...(process.stdin.isTTY && { ask }),
        open: async () => {
          if (await updateBeforeSigning(workspace, "rules update", options)) { unlockWithPassphraseFile(workspace); unlockWithRememberedPassphrase(workspace); }
          await askBeforeSigning(workspace, "rules update", NOT_SIGNED);
        } });
      const ok = message !== NOT_SIGNED && code === undefined;
      if (!ok) process.exitCode = 1;
      return options.json ? json({ ok, ...(code && { code }), message, ...change }) : message;
    }));
  words("try", "Ask whether a command, a file or a web address would run. Nothing starts")
    .action((text: string[], options: Json) => answer(options, (workspace) => options.json ? json(tryCall(workspace, { text: text.join(" "), agentId: process.env.AMC_AGENT_ID }))
      : tryLines(workspace, text.join(" "), process.env.AMC_AGENT_ID).join("\n")));
  const says = { never: "Never run a command that begins with these words", ask: "Always ask before a command that begins with these words", allow: "Run exactly this command without a question in a chat" } as const;
  for (const name of ["never", "ask", "allow"] as const) words(name, says[name]).action((text: string[], options: Json) => change(options, name, () => ({ list: RULE_WORDS[name], text: text.join(" ") })));
  words("only", "Run only commands that begin with these words, and no other").option("--exact", "only exactly this command")
    .action((text: string[], options: Json & { exact?: boolean }) => change(options, "only", () => ({ list: options.exact ? "exact" : RULE_WORDS.only, text: text.join(" ") })));
  rules.command("bring <path>").description("Bring stricter rules from Claude Code, Codex or another AMC folder").option("--json", "JSON output")
    .action((path: string, options: Json) => signInTerminal(options, "rules bring", async (workspace, ask) => {
      const brought = rulesAt(workspace, resolve(path)), picked: string[] = [];
      for (const { file, rules: found, without, had, allowed } of brought) {
        say(`${file}: ${plural(found.length, "rule can come along.", "rules can come along.")}${had > 0 ? ` ${plural(had, "stands here already.", "stand here already.")}` : ""}`);
        for (const { from, why } of without) say(`  Not brought: ${from}. ${why}`);
        if (allowed > 0) say(`  ${plural(allowed, "rule there lets", "rules there let")} commands run without a question. AMC brings none of them.`);
        for (const { id, from, list, text } of found) {
          if (picked.includes(id)) continue;
          say(`  ${from}`);
          if (await ask(`${BROUGHT[list]}: ${text}. Bring it?`)) picked.push(id);
        }
      }
      return picked.length === 0 ? null : broughtChange(workspace, brought, picked);
    }));
  const folders = rules.command("folders").description("Show which folders outside this one an agent may read").option("--json", "JSON output")
    .action((options: Json) => answer(options, (workspace) => {
      const { problem, digest, folders: seen } = rulesView(workspace);
      if (digest === null) throw new ListRefusal("RULES_NOT_TRUSTED", problem ?? "AMC cannot read the rules here.");
      const open = seen?.open ?? [];
      return options.json ? json(open) : open.length === 0 ? "Agents read no folder outside this one. An owner opens one with: amc rules folders add <folder>"
        : open.map(({ path, agent, problem: closed }) => `${path}\n  For the agent ${agent}, only for reading.${closed === null ? "" : ` Closed now: ${closed}`}`).join("\n");
    }));
  const folder = (name: "add" | "remove", says: string): Command => folders.command(`${name} <folder>`).description(says).option("--agent <name>", "the agent that it counts for; without it the agent of this folder")
    .action((path: string, options: { agent?: string }) => signInTerminal({}, `rules folders ${name}`, async (workspace) => ({ edit: editFolders(workspace, { path: resolve(path), agent: resolveAgentId(workspace, options.agent), on: name === "add" }) })));
  folder("add", "Let an agent read one more folder. It changes nothing there");
  folder("remove", "Close this folder for the agent again");
  words("remove", "Take the rules for this command away, or the check that runs it").action((text: string[], options: Json) => change(options, "remove", () => ({ remove: text.join(" ") })));
}

/** HL-03: `amc rules propose [dir]`. Prints an entry to review and sign; never writes, signs or applies anything. */
export function registerRulesCommands(program: Command): void {
  const rules = program.command("rules").description("Show, try and change what an AI may do in this folder");
  registerRuleChanges(rules);
  rules.command("propose [dir]")
    .description("Find commands that a file such as AGENTS.md forbids and that still run here, and print rules against them. It changes nothing")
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
