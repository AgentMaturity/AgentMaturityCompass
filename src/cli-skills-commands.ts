import { houseChanged } from "./org/houseEvents.js";
import { lstatSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { writeContained } from "./utils/containedFs.js";
import { resolve } from "node:path";
import type { Command } from "commander";
import { resolveAmcHome } from "./credentials/credentialsPaths.js";
import { describeUntrustedFindings } from "./shield/injection/untrustedTextScan.js";
import { acceptBatch, checkBatch } from "./skills/skillBatch.js";
import { listSkillsForPage } from "./skills/skillDesk.js";
import { planByItself, planOneByItself } from "./skills/skillByItself.js";
import { readClaudePluginManifest } from "./skills/claudePlugins.js";
import { checkGitPluginSource, withFetchedPlugin, type GitPluginSource } from "./skills/pluginGitFetch.js";
import { scanSkill } from "./skills/skillPrompt.js";
import { scanSkillTree } from "./skills/skillTreeScan.js";
import { skillSignatureText } from "./skills/skillSignature.js";
import { governedSkillCatalog, type GovernedSkill, type GovernedSkillCatalog, type HeldSkill } from "./skills/skillTiers.js";
import { SKILL_SIGNATURE_FILE } from "./skills/skillTree.js";
import { pathBudget } from "./skills/skillPathGlob.js";
import { agentDecisionRefusal, readSkillTrust, recordAddedPlugin, recordSkillReview } from "./skills/skillTrustStore.js";
import { workspaceSkillRoots } from "./skills/skillTurn.js";
import { appendOpsAuditEvent } from "./ops/audit.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { vaultStatus } from "./vault/vault.js";
import { confirmOperatorFactor, interactiveOperator, operatorRefusalText } from "./vault/operatorContext.js";

/**
 * HP-29 / HP-30: `amc skills list | inbox | review | sign | add-plugin [--git <url> --commit <sha>]`. Reading commands work anywhere; the three that
 * record a decision (review, sign, add-plugin) are refused in an agent's process. The skill's own text is printed only
 * by `review`, to the person at the terminal, with control characters escaped.
 */
const catalogHere = (): GovernedSkillCatalog => governedSkillCatalog(workspaceSkillRoots(process.cwd(), resolveAmcHome()));
const clean = (text: string): string => escapeTerminalControls(text);

/**
 * HP-29 review M2: a decision is recorded only at an interactive terminal (the check `amc trust workspace` and
 * `amc session rewind` use: no agent marker, not agent mode, stdin a terminal), after the word asked for is typed and the
 * vault passphrase is typed at this command's own prompt (confirmOperatorFactor). Flags and pipes never answer. A
 * same-user process with a pseudo-terminal that knows the passphrase still passes (HP-49).
 */
export interface PersonCheck { (workspace: string, word: string, what: string, command?: string): Promise<string | null> }
export const personConfirms: PersonCheck = async (workspace, word, what, command = `amc skills ${word}`) => {
  const operator = interactiveOperator({ workspace });
  if (!operator.ok) return `${what} needs an interactive terminal with no agent marker, and ${operatorRefusalText(operator)}. Nothing was recorded.`;
  const { readTypedLine } = await import("./setup/codingAdoption.js");
  const answer = await readTypedLine(`Type ${word} to ${what}; anything else changes nothing: `);
  if (answer?.trim() !== word) return "Not confirmed. Nothing was recorded.";
  // The shared gate for trust-state changes: the vault passphrase typed at this command's prompt, never from the environment.
  try { await confirmOperatorFactor(workspace, command, { ask: (await import("./vault/vaultCli.js")).promptPassphrase }); return null; }
  catch (error) { return `${error instanceof Error ? error.message : String(error)} Nothing was recorded.`; }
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
  const fetched = g.source === undefined ? "" : `; fetched from ${clean(g.source)}`;
  const asked = "state" in entry || g.onlyWhenAsked === undefined ? "" : g.onlyWhenAsked === "file" ? "; only when you ask (its file says so)" : "; only when you ask";
  return `${clean(entry.name)}: ${state}${asked} [${g.scope}${g.origin === null ? "" : `, ${g.origin}`}; ${clean(entry.sourcePath)}${fetched}${shadows}${budget}]`;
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
  houseChanged(resolveAmcHome(), "SKILLS_CHANGED");
  console.log(`Wrote ${SKILL_SIGNATURE_FILE} for ${clean(name)}. It counts only on machines whose trust list admits the key for the release purpose.`);
}

interface AddPluginOptions { readonly json?: boolean; readonly git?: string; readonly commit?: string }
interface FetchedFrom { readonly source: GitPluginSource; readonly check: (name: string) => void; readonly place: (name: string) => string }

/** The local-folder path. For a fetched plugin, the checked copy is moved into AMC's home only once the person typed add. */
async function addFrom(folder: string, opts: AddPluginOptions, person: PersonCheck, fetched?: FetchedFrom): Promise<void> {
  const manifest = readClaudePluginManifest(folder);
  const from = fetched === undefined ? "" : ` from ${clean(fetched.source.url)} at ${fetched.source.commit}`;
  // A fetched plugin's place must be free and the store readable before the person is asked, so a yes always ends recorded.
  if (fetched !== undefined) {
    fetched.check(manifest.name);
    if (readSkillTrust() === "corrupt") throw new Error("The skill review store is unreadable; move <AMC home>/state/skill-trust.json aside and try again. Nothing was recorded.");
  }
  const refused = await person(process.cwd(), "add", `add plugin ${manifest.name}${from}`);
  if (refused !== null) throw new Error(refused);
  const root = fetched === undefined ? folder : fetched.place(manifest.name);
  let record: ReturnType<typeof recordAddedPlugin>;
  try {
    if (fetched !== undefined && readClaudePluginManifest(root).manifestSha256 !== manifest.manifestSha256) throw new Error("The plugin changed while it was moved into place; nothing was recorded.");
    record = recordAddedPlugin({ name: manifest.name, root, manifestSha256: manifest.manifestSha256, ...(fetched === undefined ? {} : { source: fetched.source }) }, process.cwd());
  } catch (error) {
    // The copy this call placed is removed, so a later try is not refused as already present. A local folder is never touched.
    if (fetched !== undefined) rmSync(root, { recursive: true, force: true });
    throw error;
  }
  if (opts.json) { console.log(JSON.stringify({ ok: true, plugin: record, notActivated: manifest.notActivated }, null, 2)); return; }
  console.log(`Added plugin ${manifest.name}${from} at ${clean(record.root)} (manifest sha256 ${manifest.manifestSha256}). Its skills are listed as ${manifest.name}:<skill> and load only once reviewed.`);
  for (const part of manifest.notActivated) console.log(`Not activated: ${part.count} ${part.kind} entr${part.count === 1 ? "y" : "ies"} (AMC does not start a plugin's hooks, MCP servers, commands or agents).`);
}

/**
 * HP-30 `--git`: refused for an agent's process before anything else; the URL and commit are checked; the person types
 * the host (no signed host allow-list exists for skills or extensions); only then is anything fetched. Tested with local
 * repositories only (tests/pluginGitFetch.test.ts).
 */
async function addPlugin(path: string | undefined, opts: AddPluginOptions, person: PersonCheck): Promise<void> {
  if (opts.git === undefined) {
    if (opts.commit !== undefined) throw new Error("--commit goes with --git.");
    if (path === undefined) throw new Error("Give a local plugin folder, or --git <https url> --commit <40-character commit id>.");
    await addFrom(resolve(path), opts, person);
    return;
  }
  if (path !== undefined) throw new Error("Give a local folder or --git, not both.");
  const refusal = agentDecisionRefusal(process.cwd());
  if (refusal !== null) throw new Error(refusal.replace("review, accept or un-quarantine a skill", "add a plugin").replace("amc skills review", "amc skills add-plugin"));
  const { host, ...source } = checkGitPluginSource(opts.git, opts.commit);
  const refused = await person(process.cwd(), host, `fetch plugin ${clean(source.url)} at ${source.commit} from host ${clean(host)} (git runs with hooks, filters, links and submodules off; nothing is installed or run)`);
  if (refused !== null) throw new Error(refused);
  await withFetchedPlugin(source, resolveAmcHome(), process.cwd(), fetched => addFrom(fetched.tree, opts, person, { source, check: fetched.check, place: fetched.place }));
}

/** `amc skills accept <names...>`: the versions that stand here now, in one yes. Only what the page would take from its list too (skillBatch.ts). */
async function acceptMany(names: readonly string[], person: PersonCheck): Promise<void> {
  const workspace = process.cwd(), { skills } = await listSkillsForPage(workspace);
  const wanted = [...new Set(names)].map(name => {
    const here = skills.filter(one => one.name === name), one = here.find(card => card.fitsTheList);
    if (here.length === 0) throw new Error(`AMC has no skill named ${clean(name)}. See the names with: amc skills list. Nothing was recorded.`);
    if (one === undefined) throw new Error(here.some(card => card.state === "ready") ? `${clean(name)} is in use already. Nothing was recorded.`
      : `${clean(name)} has to be read first. Do that with: amc skills review ${clean(name)}. Nothing was recorded.`);
    return { name, digest: one.digest!, card: one };
  });
  await checkBatch(workspace, wanted);
  for (const { name, card } of wanted) console.log(`${clean(name)} · ${clean(card.from)} · ${card.files === 1 ? "1 file" : `${card.files} files`} · AMC found nothing odd · ${card.digest!.slice(0, 12)}`);
  console.log("You did not open these texts. AMC found nothing odd in them, but it cannot see everything.");
  const refused = await person(workspace, "accept", `accept ${wanted.length === 1 ? "this skill" : `these ${wanted.length} skills`}`);
  if (refused !== null) throw new Error(refused);
  const { accepted, left } = await acceptBatch(workspace, wanted, async (skill, step) => {
    appendOpsAuditEvent({ workspace, auditType: "SKILL_DECIDED", severity: "MEDIUM", payload: { by: "terminal", username: null, skill, decision: "accept", treeSha256: step.digest, places: step.places, textOpened: false } });
    for (const sourcePath of step.places) recordSkillReview({ name: skill, sourcePath, treeSha256: step.digest, decision: "accepted" }, workspace);
    return true;
  });
  if (accepted.length > 0) console.log(`Accepted: ${accepted.map(clean).join(", ")}. A change to any of their files needs a new review.`);
  for (const { why } of left) fail(clean(why));
}

/** `amc skills by-itself on|off [name]`: opening asks the person as a review does; closing only takes something away. */
async function byItself(choice: string, name: string | undefined, person: PersonCheck): Promise<void> {
  if (choice !== "on" && choice !== "off") throw new Error("Say on or off. For example: amc skills by-itself on");
  const on = choice === "on", workspace = process.cwd(), who = "a person in the terminal";
  const plan = () => name === undefined ? planByItself(workspace, on, who) : planOneByItself(workspace, name, undefined, on, who);
  const what = name === undefined ? "skills" : clean(name);
  if (plan().length === 0) { console.log(on ? `An AI may start ${what} by itself already.` : `Already so: ${what} only when you type a name.`); return; }
  if (on && name === undefined) console.log(GRANT_WORDS);
  if (on || !vaultStatus(workspace).unlocked) {
    const refused = await person(workspace, choice, `${on ? "let an AI start" : "stop an AI from starting"} ${what} by itself`);
    if (refused !== null) throw new Error(refused);
  }
  for (const { row, run } of plan()) {
    appendOpsAuditEvent({ workspace, auditType: row.auditType, severity: "MEDIUM", payload: { by: "terminal", username: null, ...row.payload } });
    await run();
  }
  console.log(on ? `An AI may start ${what} by itself now, in the next chat that uses this folder.`
    : `An AI starts ${name === undefined ? "a skill" : what} only when you type ${name === undefined ? "its name" : `/${what}`} now. This counts at once.`);
}
const GRANT_WORDS = "When it is missing there, AMC adds one tool to the signed list of this folder: reading a skill that somebody here accepted. Start open chats that use this folder again afterwards.";

export function registerSkillsCommands(program: Command, person: PersonCheck = personConfirms): void {
  const skills = program.command("skills").description("List skills with their tier and source, review the ones waiting, sign them, add a Claude Code plugin");
  skills.command("list").description("Every skill AMC found here: loaded ones with their tier, the rest with why not").option("--json", "JSON output")
    .action((opts: { json?: boolean }) => { try { list(opts); } catch (error) { fail(error); } });
  skills.command("inbox").description("Skills waiting for a person's review (new, imported, written by an agent, quarantined)").option("--json", "JSON output")
    .action((opts: { json?: boolean }) => { try { list({ ...opts, inbox: true }); } catch (error) { fail(error); } });
  skills.command("review <name>").description("Show a skill's text and scan result; --accept or --reject records your decision for that exact version")
    .option("--accept <digest>", "accept the version with this tree digest").option("--reject <digest>", "reject the version with this tree digest").option("--json", "JSON output")
    .action(async (name: string, opts: { accept?: string; reject?: string; json?: boolean }) => { await review(name, opts, person).catch(fail); });
  skills.command("accept <names...>").description("Accept several skills at once, only where AMC read every file and found nothing")
    .action(async (names: string[]) => { await acceptMany(names, person).catch(fail); });
  skills.command("by-itself <on|off> [name]").description("Let an AI start skills by itself, or only when you type a name; for all skills, or for one")
    .action(async (choice: string, name: string | undefined) => { await byItself(choice, name, person).catch(fail); });
  skills.command("sign <name>").description("Write SKILL.sig.json over the skill's tree digest with your signing key")
    .requiredOption("--key <file>", "private key (PEM)").requiredOption("--pubkey <file>", "the matching public key (PEM)")
    .action(async (name: string, opts: { key: string; pubkey: string }) => { await sign(name, opts, person).catch(fail); });
  skills.command("add-plugin [path]").description("Add a Claude Code plugin from a local folder or from git at one commit; its skills need a review, its hooks and servers are not started")
    .option("--git <url>", "fetch the plugin from this https URL (no credentials, ssh or file URLs)").option("--commit <sha>", "with --git: the full 40-character commit id to fetch")
    .option("--json", "JSON output")
    .action(async (path: string | undefined, opts: AddPluginOptions) => { await addPlugin(path, opts, person).catch(fail); });
}
