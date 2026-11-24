import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { writeContained } from "./utils/containedFs.js";
import { resolve } from "node:path";
import type { Command } from "commander";
import { resolveAmcHome } from "./credentials/credentialsPaths.js";
import { describeUntrustedFindings } from "./shield/injection/untrustedTextScan.js";
import { readClaudePluginManifest } from "./skills/claudePlugins.js";
import { scanSkill } from "./skills/skillPrompt.js";
import { scanSkillTree } from "./skills/skillTreeScan.js";
import { skillSignatureText } from "./skills/skillSignature.js";
import { governedSkillCatalog, type GovernedSkill, type GovernedSkillCatalog, type HeldSkill } from "./skills/skillTiers.js";
import { SKILL_SIGNATURE_FILE } from "./skills/skillTree.js";
import { pathBudget } from "./skills/skillPathGlob.js";
import { agentDecisionRefusal, recordAddedPlugin, recordSkillReview } from "./skills/skillTrustStore.js";
import { workspaceSkillRoots } from "./skills/skillTurn.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { interactiveOperator, operatorRefusalText } from "./vault/operatorContext.js";

/**
 * HP-29 / HP-30: `amc skills list | inbox | review | sign | add-plugin`. Reading commands work anywhere; the three that
 * record a decision (review, sign, add-plugin) are refused in an agent's process. The skill's own text is printed only
 * by `review`, to the person at the terminal, with control characters escaped.
 */
const catalogHere = (): GovernedSkillCatalog => governedSkillCatalog(workspaceSkillRoots(process.cwd(), resolveAmcHome()));
const clean = (text: string): string => escapeTerminalControls(text);

/**
 * HP-29 review M2: a decision is recorded only for a person at an interactive terminal (the check `amc trust workspace`
 * and `amc session rewind` use: no agent marker, not agent mode, stdin a terminal) who then types the word asked for.
 * Flags and pipes never answer. Under `--unsafe-unconfined-shell` an agent's shell runs as you, and if it also has a
 * terminal this is the only barrier (HP-49).
 */
export interface PersonCheck { (workspace: string, word: string, what: string): Promise<string | null> }
export const personConfirms: PersonCheck = async (workspace, word, what) => {
  const operator = interactiveOperator({ workspace });
  if (!operator.ok) return `${what} needs a person at an interactive terminal, and ${operatorRefusalText(operator)}. Nothing was recorded.`;
  const { readTypedLine } = await import("./setup/codingAdoption.js");
  const answer = await readTypedLine(`Type ${word} to ${what}; anything else changes nothing: `);
  return answer?.trim() === word ? null : "Not confirmed. Nothing was recorded.";
};

function fail(error: unknown): void {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

function line(entry: GovernedSkill | HeldSkill, overBudget: ReadonlySet<string> = new Set()): string {
  const g = entry.governance;
  const budget = overBudget.has(entry.name) ? "; its paths globs are past the catalog's size budget, so the model is never offered it by paths" : "";
  const state = "state" in entry ? `not loaded (${entry.state}): ${entry.reason}` : `loads (${g.tier})`;
  const shadows = g.shadows.length === 0 ? "" : `; shadows ${g.shadows.map(clean).join(", ")}`;
  return `${clean(entry.name)}: ${state} [${g.scope}${g.origin === null ? "" : `, ${g.origin}`}; ${clean(entry.sourcePath)}${shadows}${budget}]`;
}

const summary = (entry: GovernedSkill | HeldSkill): Record<string, unknown> => ({ name: entry.name, sourcePath: entry.sourcePath,
  ...("state" in entry ? { state: entry.state, reason: entry.reason } : { state: "loads" }), ...entry.governance });

function list(opts: { json?: boolean; inbox?: boolean }): void {
  const catalog = catalogHere();
  const waiting = catalog.held.filter(one => one.state === "unreviewed" || one.state === "quarantined" || one.state === "changed-this-session");
  const entries: (GovernedSkill | HeldSkill)[] = opts.inbox ? waiting : [...catalog.skills, ...catalog.held];
  if (opts.json) { console.log(JSON.stringify({ skills: entries.map(summary) }, null, 2)); return; }
  if (entries.length === 0) { console.log(opts.inbox ? "Nothing waits for a review." : "No skills found."); return; }
  const { over } = pathBudget(catalog.skills);
  for (const entry of entries) console.log(line(entry, over));
  if (opts.inbox) console.log("Review one with: amc skills review <name>");
}

function find(name: string): { readonly skill: NonNullable<HeldSkill["skill"]>; readonly entry: GovernedSkill | HeldSkill } {
  const catalog = catalogHere();
  const entry = [...catalog.skills, ...catalog.held].find(one => one.name === name);
  const skill = entry === undefined ? undefined : "state" in entry ? entry.skill : entry;
  if (entry === undefined || skill === undefined) throw new Error(`No readable skill named "${name}". See: amc skills list`);
  return { skill, entry };
}

async function review(name: string, opts: { accept?: string; reject?: string; json?: boolean }, person: PersonCheck): Promise<void> {
  const { skill, entry } = find(name);
  const tree = entry.governance.treeSha256;
  const decision = opts.accept !== undefined ? "accepted" : opts.reject !== undefined ? "rejected" : null;
  if (decision === null) { showForReview(skill, entry, opts.json === true); return; }
  if (opts.accept !== undefined && opts.reject !== undefined) throw new Error("Give --accept or --reject, not both.");
  if (tree === null) throw new Error("This skill has no tree digest (too large or unreadable), so it cannot be reviewed.");
  if ((opts.accept ?? opts.reject) !== tree) throw new Error(`The digest you gave is not this skill's current digest (${tree}). Run amc skills review ${name} again and read it as it is now.`);
  const refused = await person(process.cwd(), decision === "accepted" ? "accept" : "reject", `${decision === "accepted" ? "accept" : "reject"} skill ${clean(name)} at this digest`);
  if (refused !== null) throw new Error(refused);
  const record = recordSkillReview({ name, sourcePath: skill.directory ?? skill.sourcePath, treeSha256: tree, decision }, process.cwd());
  console.log(opts.json ? JSON.stringify({ ok: true, review: record }, null, 2) : `Recorded: ${decision} ${clean(name)} at digest ${tree}. A change to any of its files needs a new review.`);
}

function showForReview(skill: NonNullable<HeldSkill["skill"]>, entry: GovernedSkill | HeldSkill, json: boolean): void {
  const scan = scanSkill(skill);
  const findings = scan === null ? "none" : describeUntrustedFindings(scan.findings);
  const tree = entry.governance.treeSha256;
  const files = scanSkillTree(skill)?.files ?? [];
  if (json) { console.log(JSON.stringify({ ...summary(entry), scan: findings, files, description: skill.description, body: skill.body }, null, 2)); return; }
  console.log(line(entry));
  console.log(`Scan findings: ${findings}`);
  console.log(`Description: ${clean(skill.description)}`);
  console.log("----- skill text (as written; control characters escaped) -----");
  console.log(clean(skill.body));
  console.log("----- end of skill text -----");
  // Review L4: every file the digest covers, with its size and its own scan result.
  for (const file of files) console.log(`File ${clean(file.path)}: ${file.bytes} bytes, ${file.kind}${file.kind === "text" ? `, scan: ${file.findings.length === 0 ? "none" : file.findings}` : " (not scanned)"}`);
  if (skill.directory !== undefined) console.log(`Read the other files in ${clean(skill.directory)} before you accept; the digest covers all of them.`);
  if (tree !== null) console.log(`To accept this exact version: amc skills review ${clean(skill.name)} --accept ${tree}\nTo reject it: amc skills review ${clean(skill.name)} --reject ${tree}`);
}

async function sign(name: string, opts: { key: string; pubkey: string }, person: PersonCheck): Promise<void> {
  const refusal = agentDecisionRefusal(process.cwd());
  if (refusal !== null) throw new Error(refusal.replace("review, accept or un-quarantine", "sign"));
  const { skill, entry } = find(name);
  const refused = await person(process.cwd(), "sign", `sign skill ${clean(name)}`);
  if (refused !== null) throw new Error(refused);
  if (skill.directory === undefined || entry.governance.treeSha256 === null) throw new Error("Only a skill folder with a tree digest can be signed.");
  // The skill folder must be a real folder at its own path; the file is written through an exclusive, no-follow temporary
  // and renamed over a regular file only (writeContained), so a planted link can never redirect the write.
  if (lstatSync(skill.directory).isSymbolicLink() || realpathSync(skill.directory) !== resolve(skill.directory)) throw new Error("The skill folder is not a plain folder at its own path; nothing was written.");
  writeContained(skill.directory, SKILL_SIGNATURE_FILE, skillSignatureText(entry.governance.treeSha256, readFileSync(opts.key, "utf8"), readFileSync(opts.pubkey, "utf8")), 0o644);
  console.log(`Wrote ${SKILL_SIGNATURE_FILE} for ${clean(name)}. It counts only on machines whose trust list admits the key for the release purpose.`);
}

async function addPlugin(path: string, opts: { json?: boolean }, person: PersonCheck): Promise<void> {
  const root = resolve(path);
  const manifest = readClaudePluginManifest(root);
  const refused = await person(process.cwd(), "add", `add plugin ${manifest.name}`);
  if (refused !== null) throw new Error(refused);
  const record = recordAddedPlugin({ name: manifest.name, root, manifestSha256: manifest.manifestSha256 }, process.cwd());
  if (opts.json) { console.log(JSON.stringify({ ok: true, plugin: record, notActivated: manifest.notActivated }, null, 2)); return; }
  console.log(`Added plugin ${manifest.name} from ${clean(record.root)} (manifest sha256 ${manifest.manifestSha256}). Its skills are listed as ${manifest.name}:<skill> and load only once reviewed.`);
  for (const part of manifest.notActivated) console.log(`Not activated: ${part.count} ${part.kind} entr${part.count === 1 ? "y" : "ies"} (AMC does not start a plugin's hooks, MCP servers, commands or agents).`);
}

export function registerSkillsCommands(program: Command, person: PersonCheck = personConfirms): void {
  const skills = program.command("skills").description("List skills with their tier and source, review the ones waiting, sign them, add a local Claude Code plugin");
  skills.command("list").description("Every skill AMC found here: loaded ones with their tier, the rest with why not").option("--json", "JSON output")
    .action((opts: { json?: boolean }) => { try { list(opts); } catch (error) { fail(error); } });
  skills.command("inbox").description("Skills waiting for a person's review (new, imported, written by an agent, quarantined)").option("--json", "JSON output")
    .action((opts: { json?: boolean }) => { try { list({ ...opts, inbox: true }); } catch (error) { fail(error); } });
  skills.command("review <name>").description("Show a skill's text and scan result; --accept or --reject records your decision for that exact version")
    .option("--accept <digest>", "accept the version with this tree digest").option("--reject <digest>", "reject the version with this tree digest").option("--json", "JSON output")
    .action(async (name: string, opts: { accept?: string; reject?: string; json?: boolean }) => { await review(name, opts, person).catch(fail); });
  skills.command("sign <name>").description("Write SKILL.sig.json over the skill's tree digest with your signing key")
    .requiredOption("--key <file>", "private key (PEM)").requiredOption("--pubkey <file>", "the matching public key (PEM)")
    .action(async (name: string, opts: { key: string; pubkey: string }) => { await sign(name, opts, person).catch(fail); });
  skills.command("add-plugin <path>").description("Add a Claude Code plugin from a local folder; its skills need a review, its hooks and servers are not started")
    .option("--json", "JSON output")
    .action(async (path: string, opts: { json?: boolean }) => { await addPlugin(path, opts, person).catch(fail); });
}
