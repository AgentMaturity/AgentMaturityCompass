import { changedLines, registerSkillCarryCommands } from "./cli-skills-carry.js";
import { houseChanged } from "./org/houseEvents.js";
import { lstatSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { writeContained } from "./utils/containedFs.js";
import { basename, resolve, sep } from "node:path";
import type { Command } from "commander";
import { checkpointRootInWorkspace } from "./catalog/compiler/activate.js";
import { resolveAmcHome } from "./credentials/credentialsPaths.js";
import { describeUntrustedFindings } from "./shield/injection/untrustedTextScan.js";
import { acceptBatch, checkBatch } from "./skills/skillBatch.js";
import { listSkillsForPage, sentence } from "./skills/skillDesk.js";
import { planByItself, planOneByItself } from "./skills/skillByItself.js";
import { readClaudePluginManifest } from "./skills/claudePlugins.js";
import { changedSince, checkGitPluginSource, withFetchedPlugin, type GitPluginSource } from "./skills/pluginGitFetch.js";
import { scanSkill } from "./skills/skillPrompt.js";
import { StepRefusal } from "./studio/localOwner.js";
import { scanSkillFiles, scanSkillTree } from "./skills/skillTreeScan.js";
import { skillSignatureText } from "./skills/skillSignature.js";
import { isReadyPlace } from "./skills/readyTasks.js";
import type { SkillStep } from "./skills/skillSteps.js";
import { governedSkillCatalog, type GovernedSkill, type GovernedSkillCatalog, type HeldSkill } from "./skills/skillTiers.js";
import { SKILL_SIGNATURE_FILE } from "./skills/skillTree.js";
import { pathBudget } from "./skills/skillPathGlob.js";
import { fetchRow, leavesAlone, planPluginRemoval, planPluginSwitch, readPlugins } from "./skills/pluginDesk.js";
import { setPluginAside } from "./skills/skillsRemoved.js";
import { agentDecisionRefusal, pluginDecisionRefusal, readSkillTrust, realSkillPath, recordAddedPlugin, recordSkillReview } from "./skills/skillTrustStore.js";
import { stateRootHome } from "./utils/machineStateRoots.js";
import { workspaceSkillRoots } from "./skills/skillTurn.js";
import { appendOpsAuditEvent } from "./ops/audit.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { vaultStatus } from "./vault/vault.js";
import { confirmOperatorFactor, interactiveOperator, operatorRefusalText } from "./vault/operatorContext.js";

/**
 * HP-29 / HP-30: `amc skills list | inbox | review | sign | add-plugin [--git <url> --commit <sha>]`. Reading commands work anywhere; the three that
 * record a decision (review, sign, add-plugin) are refused in an agent's process. The skill's own text is printed only
 * by `review`, to the person at the terminal, with control characters escaped. Without a name `review` goes through all
 * that wait, and one passphrase at the end covers the ones with a yes.
 */
export const catalogHere = (workspace = process.cwd()): GovernedSkillCatalog => governedSkillCatalog(workspaceSkillRoots(workspace, resolveAmcHome()));
const clean = (text: string): string => escapeTerminalControls(text);

/**
 * HP-29 review M2: a decision is recorded only at an interactive terminal (the check `amc trust workspace` and
 * `amc session rewind` use: no agent marker, not agent mode, stdin a terminal), after the word asked for is typed and the
 * vault passphrase is typed at this command's own prompt (confirmOperatorFactor). Flags and pipes never answer. A
 * same-user process with a pseudo-terminal that knows the passphrase still passes (HP-49).
 * No word ("") is asked for when the person said yes at this command already.
 */
export interface PersonCheck { (workspace: string, word: string, what: string, command?: string): Promise<string | null> }
export const personConfirms: PersonCheck = async (workspace, word, what, command = `amc skills ${word}`) => {
  const operator = interactiveOperator({ workspace });
  if (!operator.ok) return `${what} needs an interactive terminal with no agent marker, and ${operatorRefusalText(operator)}. Nothing was recorded.`;
  if (word !== "") {
    const { readTypedLine } = await import("./setup/codingAdoption.js");
    const answer = await readTypedLine(`Type ${word} to ${what}; anything else changes nothing: `);
    if (answer?.trim() !== word) return "Not confirmed. Nothing was recorded.";
  }
  // The shared gate for trust-state changes: the vault passphrase typed at this command's prompt, never from the environment.
  try { await confirmOperatorFactor(workspace, command, { ask: (await import("./vault/vaultCli.js")).promptPassphrase }); return null; }
  catch (error) { return `${error instanceof Error ? error.message : String(error)} Nothing was recorded.`; }
};

function fail(error: unknown): void {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

const HELD: Readonly<Record<HeldSkill["state"], string>> = { unreviewed: "waits for your yes", quarantined: "is held back", rejected: "was stopped", "changed-this-session": "changed just now", floor: "is not allowed here", unreadable: "cannot be used" };
const WORKS: Readonly<Record<GovernedSkill["governance"]["tier"], string>> = { builtin: "comes with AMC", signed: "works, it is signed", reviewed: "works, you accepted it", unreviewed: "works, it belongs to this folder" };
const ORIGIN = { "agent-authored": "new or changed during a chat", imported: "brought along", plugin: "" } as const;

function line(entry: GovernedSkill | HeldSkill, overBudget: ReadonlySet<string> = new Set()): string {
  const g = entry.governance, name = clean(entry.name);
  if ("state" in entry) {
    const why = clean(sentence(entry.reason.replace(/ A person reviews it with: .*$/, "")));
    return `${name} ${HELD[entry.state]}.${entry.state === "unreviewed" && !entry.reason.includes("signature") ? "" : ` ${why}`} ${place(entry)}`;
  }
  const asked = g.onlyWhenAsked === undefined ? "" : g.onlyWhenAsked === "file" ? ", only when you ask (its file says so)" : ", only when you ask";
  const budget = overBudget.has(entry.name) ? " Too many skills name files, so an AI does not hear of this one by itself." : "";
  return `${name} ${WORKS[g.tier]}${asked}.${budget}${g.tier === "builtin" ? "" : ` ${place(entry)}`}`;
}

/** `~` for the home folder and `./` for this one, as a person writes it. */
function short(path: string): string {
  const under = (folder: string): string | null => path.startsWith(folder + sep) ? path.slice(folder.length + 1) : null;
  const here = under(realSkillPath(process.cwd())), home = under(realSkillPath(stateRootHome()));
  return here !== null ? `./${here}` : home !== null ? `~/${home}` : path;
}

/** Where it stands, where it came from, and which other ones of its name do not count. */
function place({ governance: g, sourcePath }: GovernedSkill | HeldSkill): string {
  const others = g.shadows.filter(one => !isReadyPlace(one));
  return `[${[clean(short(sourcePath)), g.origin === null ? "" : ORIGIN[g.origin], g.source === undefined ? "" : `fetched from ${clean(g.source)}`,
    others.length === 0 ? "" : `it counts, and not ${others.map(one => clean(short(one))).join(", ")}`].filter(Boolean).join("; ")}]`;
}

const summary = (entry: GovernedSkill | HeldSkill): Record<string, unknown> => ({ name: entry.name, sourcePath: entry.sourcePath,
  ...("state" in entry ? { state: entry.state, reason: entry.reason } : { state: "loads" }), ...entry.governance });

const NOTHING_WAITS = "No skill waits for you.";
export const waits = (one: GovernedSkill | HeldSkill): one is HeldSkill => "state" in one && (one.state === "unreviewed" || one.state === "quarantined" || one.state === "changed-this-session");
/** Where a person puts a skill of their own. The page Skills and docs/START_HERE.md name the same two places. */
const YOUR_OWN = "A skill of your own is a folder with a file SKILL.md. Put it into ~/.amc/skills for all folders, or into .amc/skills for this one.";

function list(opts: { json?: boolean; inbox?: boolean }): void {
  const catalog = catalogHere(), waiting = catalog.held.filter(waits);
  const entries: readonly (GovernedSkill | HeldSkill)[] = opts.inbox ? waiting : [...catalog.skills, ...catalog.held];
  if (opts.json) { console.log(JSON.stringify({ skills: entries.map(summary) }, null, 2)); return; }
  const { over } = pathBudget(catalog.skills);
  for (const entry of entries) console.log(line(entry, over));
  if (waiting.length > 0) console.log(`${waiting.length === 1 ? "One waits" : `${waiting.length} wait`} for you. To read ${waiting.length === 1 ? "it" : "them one after the other"} and say yes or no: amc skills review`);
  else if (opts.inbox) console.log(NOTHING_WAITS);
  if (!opts.inbox) console.log(YOUR_OWN);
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
  if (decision === null) {
    const unread = showForReview(skill, entry, opts.json === true);
    if (opts.json === true || tree === null) return;
    const asks = waits(entry) && !heldBack(entry), closed = asks && personHere() ? noRecordsHere(process.cwd()) : null;
    if (closed !== null) console.log(closed);
    else if (asks && personHere()) await acceptShown(await yesTo(entry, false) === true ? [{ entry, unread }] : [], person);
    else console.log(`${asks ? `To use it: amc skills accept ${clean(name)}\n` : ""}To accept or stop exactly this version: amc skills review ${clean(name)} --accept ${tree}, or the same with --reject`);
    return;
  }
  if (opts.accept !== undefined && opts.reject !== undefined) throw new Error("Give --accept or --reject, not both.");
  if (tree === null) throw new Error("This skill has no tree digest (too large or unreadable), so it cannot be reviewed.");
  if ((opts.accept ?? opts.reject) !== tree) throw new Error(`The digest you gave is not this skill's current digest (${tree}). Run amc skills review ${name} again and read it as it is now.`);
  const refused = await person(process.cwd(), decision === "accepted" ? "accept" : "reject", `${decision === "accepted" ? "accept" : "reject"} skill ${clean(name)} at this digest`);
  if (refused !== null) throw new Error(refused);
  const record = recordSkillReview({ name, sourcePath: skill.directory ?? skill.sourcePath, treeSha256: tree, decision }, process.cwd());
  console.log(opts.json ? JSON.stringify({ ok: true, review: record }, null, 2) : `Recorded: ${decision} ${clean(name)} at digest ${tree}. A change to any of its files needs a new review.`);
}

/** Shows a skill, and names the files of it that AMC did not print. */
function showForReview(skill: NonNullable<HeldSkill["skill"]>, entry: GovernedSkill | HeldSkill, json: boolean): readonly string[] {
  const scan = scanSkill(skill);
  const findings = scan === null ? "none" : describeUntrustedFindings(scan.findings);
  const files = (skill.directory === undefined ? scanSkillFiles([{ path: basename(skill.sourcePath), bytes: readFileSync(skill.sourcePath) }], basename(skill.sourcePath)) : scanSkillTree({ directory: skill.directory }))?.files ?? [];
  if (json) { console.log(JSON.stringify({ ...summary(entry), scan: findings, files, description: skill.description, body: skill.body }, null, 2)); return []; }
  console.log(line(entry));
  console.log(`What it is for: ${clean(skill.description)}`);
  console.log("----- its text, as it stands -----");
  console.log(clean(skill.body));
  console.log("----- end of its text -----");
  console.log(scan === null ? "AMC looked for known tricks in this text and found none. It cannot see everything." : `AMC's scan found: ${findings}. Read those places first.`);
  // Review L4: every file the digest covers, with its size and its own scan result.
  for (const file of files) console.log(`File ${clean(file.path)}: ${file.bytes} bytes, ${file.kind}${file.kind === "text" ? `, scan: ${file.findings.length === 0 ? "none" : file.findings}` : " (not scanned)"}`);
  const unread = files.map(file => file.path).filter(path => path !== basename(skill.sourcePath)), one = unread.length === 1;
  if (skill.directory !== undefined && unread.length > 0) console.log(`AMC did not show ${one ? "1 more file" : `${unread.length} more files`}: ${unread.map(clean).join(", ")}. Read ${one ? "it" : "them"} in ${clean(skill.directory)}. Your yes covers ${one ? "it" : "them"} too.`);
  return unread;
}

/** AMC's scan found something in it, or could not read all of it. Such a skill gets its yes alone and by its fingerprint, never together with others. */
const heldBack = (entry: HeldSkill): boolean => entry.state === "quarantined";
/** A skill that stood on the screen, and what of it did not. */
interface Shown { readonly entry: HeldSkill; readonly unread: readonly string[] }
const personHere = (): boolean => interactiveOperator({ workspace: process.cwd() }).ok;
/** Why AMC can write no yes into the records of this folder, said before the first question. Null: it can. */
export const noRecordsHere = (workspace: string): string | null => checkpointRootInWorkspace(workspace)
  ? "AMC keeps no records in a folder that holds AMC's own files, such as your home folder. Go to a folder that you work in, and type the same there." : null;

/** The answer to one skill that was shown. Null: the person stops here. */
async function yesTo(entry: HeldSkill, more: boolean): Promise<boolean | null> {
  const { readTypedLine } = await import("./setup/codingAdoption.js");
  for (;;) {
    const answer = (await readTypedLine(`May an AI use ${clean(entry.name)}? y (yes), n (not now)${more ? " or q (stop here)" : ""}, then Enter: `))?.trim().toLowerCase();
    if (answer === "y" || answer === "yes") return true;
    if (answer === "n" || answer === "no") return false;
    if (answer === undefined || answer === "q") return null;
  }
}

/** `amc skills review` without a name: each one that waits is shown and gets a yes or a no. One passphrase covers the ones with a yes. */
async function reviewAll(person: PersonCheck): Promise<void> {
  const waiting = catalogHere().held.filter(waits), chosen: Shown[] = [];
  if (waiting.length === 0 || !personHere()) { list({ inbox: true }); return; }
  const closed = noRecordsHere(process.cwd());
  if (closed !== null) throw new Error(closed);
  for (const [at, entry] of waiting.entries()) {
    console.log(`\n${at + 1} of ${waiting.length}`);
    if (entry.skill === undefined || entry.governance.treeSha256 === null) { console.log(line(entry)); continue; }
    if (heldBack(entry)) { console.log(`${line(entry)}\nRead it alone and decide: amc skills review ${clean(entry.name)}`); continue; }
    const unread = showForReview(entry.skill, entry, false), yes = await yesTo(entry, waiting.length > 1);
    if (yes === null) break;
    if (yes) chosen.push({ entry, unread });
  }
  await acceptShown(chosen, person);
}

/** Records the yes for exactly the versions that were shown. One that changed since is left out. The row says that a text was read only when AMC printed all of it. */
async function acceptShown(shown: readonly Shown[], person: PersonCheck): Promise<void> {
  const workspace = process.cwd();
  if (shown.length === 0) { console.log("Nothing was recorded. What waits still waits."); return; }
  const names = shown.map(({ entry }) => clean(entry.name)).join(", ");
  console.log(`\nYou said yes to ${names}.`);
  const refused = await person(workspace, "", `accept ${names}`, "amc skills review");
  if (refused !== null) throw new Error(refused);
  const { left, accepted } = await acceptBatch(workspace, shown.map(({ entry }) => ({ name: entry.name, digest: entry.governance.treeSha256! })),
    (skill, step) => acceptOne(workspace, shown.some(({ entry, unread }) => entry.name === skill && entry.governance.treeSha256 === step.digest && unread.length === 0))(skill, step));
  if (accepted.length > 0) console.log(`Accepted: ${accepted.map(clean).join(", ")}. In a chat, type / and the name. A change to any of their files needs a new yes.`);
  for (const { why } of left) fail(clean(why));
}

const acceptOne = (workspace: string, textOpened: boolean) => async (skill: string, step: SkillStep): Promise<boolean> => {
  await carryOut({ auditType: "SKILL_DECIDED", payload: { skill, decision: "accept", treeSha256: step.digest, places: step.places, textOpened } }, "SKILL_DECISION_FAILED", () => {
    for (const sourcePath of step.places) recordSkillReview({ name: skill, sourcePath, treeSha256: step.digest, decision: "accepted" }, workspace);
  });
  return true;
};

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

const writeRow = ({ auditType, payload }: { readonly auditType: string; readonly payload: Record<string, unknown> }): unknown =>
  appendOpsAuditEvent({ workspace: process.cwd(), auditType, severity: "MEDIUM", payload: { by: "terminal", username: null, ...payload } });

/** The row, then the step. A step that does not work out leaves a row of its own, as on the page. */
export async function carryOut<T>(row: { readonly auditType: string; readonly payload: Record<string, unknown> }, failed: string, run: () => T | Promise<T>): Promise<T> {
  writeRow(row);
  try { return await run(); } catch (error) {
    writeRow({ auditType: failed, payload: { ...row.payload, step: row.auditType, reason: error instanceof StepRefusal ? error.code : "UNKNOWN" } });
    throw error;
  }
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
  const root = fetched === undefined ? folder : fetched.place(manifest.name), trusted = readSkillTrust();
  const before = trusted === "corrupt" ? undefined : trusted.plugins.find(one => one.name === manifest.name);
  let record: ReturnType<typeof recordAddedPlugin>;
  try {
    if (fetched !== undefined && readClaudePluginManifest(root).manifestSha256 !== manifest.manifestSha256) throw new Error("The plugin changed while it was moved into place; nothing was recorded.");
    writeRow({ auditType: "ADDON_DECIDED", payload: { decision: before === undefined ? "added" : "another version", kind: "claude-plugin", addon: manifest.name,
      address: fetched?.source.url ?? null, commit: fetched?.source.commit ?? null, manifestSha256: manifest.manifestSha256 } });
    record = recordAddedPlugin({ name: manifest.name, root, manifestSha256: manifest.manifestSha256, ...(fetched === undefined ? {} : { source: fetched.source }) }, process.cwd());
  } catch (error) {
    // The copy this call placed is removed, so a later try is not refused as already present. A local folder is never touched.
    if (fetched !== undefined) rmSync(root, { recursive: true, force: true });
    throw error;
  }
  // The copy that this one takes the place of. A folder that somebody else keeps stays where it is.
  if (before !== undefined && before.root !== record.root) setPluginAside(before.root);
  if (opts.json) { console.log(JSON.stringify({ ok: true, plugin: record, notActivated: manifest.notActivated }, null, 2)); return; }
  console.log(`Added plugin ${manifest.name}${from} at ${clean(record.root)} (manifest sha256 ${manifest.manifestSha256}). Its skills are listed as ${manifest.name}:<skill> and load only once reviewed.`);
  if (manifest.notActivated.length > 0) console.log(leavesAlone(manifest));
}

/**
 * HP-30 `--git`: refused for an agent's process before anything else; the URL and commit are checked; the person types
 * the host (no signed host allow-list exists for skills or extensions); only then is anything fetched. Tested with local
 * repositories only (tests/pluginGitFetch.test.ts).
 */
async function addPlugin(path: string | undefined, opts: AddPluginOptions, person: PersonCheck): Promise<void> {
  if (opts.git === undefined) {
    if (opts.commit !== undefined) throw new Error("--commit goes with --git.");
    if (path === undefined) throw new Error("Give a local plugin folder, or --git <https url>.");
    await addFrom(resolve(path), opts, person);
    return;
  }
  if (path !== undefined) throw new Error("Give a local folder or --git, not both.");
  const refusal = pluginDecisionRefusal(process.cwd());
  if (refusal !== null) throw new Error(refusal);
  const { host, ...source } = checkGitPluginSource(opts.git, opts.commit);
  const refused = await person(process.cwd(), host, `fetch plugin ${clean(source.url)} ${source.commit === "" ? "in its newest version" : `at ${source.commit}`} from host ${clean(host)} (git runs with hooks, filters, links and submodules off; nothing is installed or run)`);
  if (refused !== null) throw new Error(refused);
  writeRow(fetchRow(source, "claude-plugin"));
  await withFetchedPlugin(source, resolveAmcHome(), process.cwd(), fetched => addFrom(fetched.tree, opts, person, { source: { ...source, commit: fetched.commit }, check: fetched.check, place: fetched.place }));
}

/** `amc plugin update [name]`: the newest version of a plugin that came from an address, or of all of them, one after the other. */
async function updatePlugins(name: string | undefined, person: PersonCheck): Promise<void> {
  const workspace = process.cwd(), refusal = pluginDecisionRefusal(workspace), store = readSkillTrust();
  if (refusal !== null) throw new Error(refusal);
  const wanted = (store === "corrupt" ? [] : store.plugins).filter(one => one.source !== undefined && (name === undefined || one.name === name));
  if (wanted.length === 0) throw new Error(name === undefined ? "No plugin here came from an address. See them with: amc skills plugins" : `No plugin named ${clean(name)} came from an address. See them with: amc skills plugins`);
  const refused = await person(workspace, "look", `ask ${[...new Set(wanted.map(one => new URL(one.source!.url).host))].map(clean).join(", ")} for the newest version of ${wanted.map(one => one.name).join(", ")} (nothing from there is started)`, "amc plugin update");
  if (refused !== null) throw new Error(refused);
  const failed: string[] = [];
  for (const { name: called, root, source: had } of wanted) {
    const source = { url: had!.url, commit: "", ...(had!.ref !== undefined && { ref: had!.ref }) };
    try {
      writeRow(fetchRow(source, "claude-plugin"));
      await withFetchedPlugin(source, resolveAmcHome(), workspace, async fetched => {
        if (fetched.commit === had!.commit) { console.log(`${called}: you have the newest version.`); return; }
        const now = readClaudePluginManifest(fetched.tree).name;
        if (now !== called) throw new Error(`the newest version has the name ${clean(now)}. Add that one with: amc skills add-plugin --git ${clean(source.url)}`);
        console.log([`${called}: version ${fetched.commit.slice(0, 12)}${fetched.date === "" ? "" : `, made on ${fetched.date.slice(0, 10)}`}`, ...changedLines(changedSince(root, fetched.tree) ?? [])].join("\n"));
        await addFrom(fetched.tree, {}, person, { source: { ...source, commit: fetched.commit }, check: fetched.check, place: fetched.place });
      });
    } catch (error) { failed.push(`${called}: ${error instanceof Error ? error.message : "AMC could not look."}`); }
  }
  if (failed.length > 0) throw new Error(failed.join("\n"));
}

const PLUGIN_STATES = { on: "on", off: "switched off", changed: "changed since it was added, so AMC uses nothing of it", gone: "AMC cannot read its folder" } as const;
async function listPlugins(opts: { json?: boolean }): Promise<void> {
  const plugins = await readPlugins(process.cwd());
  if (opts.json) { console.log(JSON.stringify({ plugins }, null, 2)); return; }
  if (plugins.length === 0) console.log("No plugin of Claude Code was added on this computer. Add one with: amc skills add-plugin");
  for (const one of plugins) console.log([`${clean(one.name)}: ${PLUGIN_STATES[one.state]}`, ...(one.state === "on" ? [`${one.work} ${one.work === 1 ? "skill works" : "skills work"}, ${one.wait} ${one.wait === 1 ? "waits" : "wait"}${one.refused > 0 ? `, ${one.refused} refused` : ""}`] : []),
    one.address === null ? clean(one.folder) : `${clean(one.address)} at ${one.version}`, ...(one.leaves === "" ? [] : [one.leaves])].join(" · "));
}

/** `amc skills plugin off|on|remove <name>`, planned as on the page and asked like every other decision here. */
async function onePlugin(what: string, name: string, person: PersonCheck): Promise<void> {
  if (what !== "off" && what !== "on" && what !== "remove") throw new Error("Say off, on or remove. For example: amc skills plugin off tools");
  const workspace = process.cwd(), who = "a person in the terminal";
  const plan = () => what === "remove" ? planPluginRemoval(workspace, name, who) : planPluginSwitch(workspace, name, what === "off", who);
  plan();
  const refused = await person(workspace, what, `${what === "remove" ? "remove" : `switch ${what}`} the plugin ${clean(name)}`, `amc skills plugin ${what}`);
  if (refused !== null) throw new Error(refused);
  const { row, run } = plan();
  await carryOut(row, "ADDON_DECISION_FAILED", run);
  console.log(what === "off" ? `${clean(name)} is off. No chat uses its skills until you switch it on again.` : what === "on" ? `${clean(name)} is on again. Its skills work in the next chat.`
    : `${clean(name)} is removed. No chat uses its skills.`);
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
  const accepted: string[] = [];
  const { left } = await acceptBatch(workspace, wanted, async (skill, step) => {
    await acceptOne(workspace, false)(skill, step);
    accepted.push(clean(skill));
    return true;
  }).finally(() => { // also when a later one stopped the command
    if (accepted.length > 0) console.log(`Accepted: ${accepted.join(", ")}. A change to any of their files needs a new review.`);
  });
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
    await carryOut(row, "SKILL_DECISION_FAILED", run);
  }
  console.log(on ? `An AI may start ${what} by itself now, in the next chat that uses this folder.`
    : `An AI starts ${name === undefined ? "a skill" : what} only when you type ${name === undefined ? "its name" : `/${what}`} now. This counts at once.`);
}
const GRANT_WORDS = "When it is missing there, AMC adds one tool to the signed list of this folder: reading a skill that somebody here accepted. Start open chats that use this folder again afterwards.";

export function registerPluginUpdateCommand(plugin: Command, person: PersonCheck = personConfirms): void {
  plugin.command("update [name]").description("Look for a newer version of a Claude Code plugin that came from an address, show what is different, and take it after your yes; without a name, all of them")
    .action(async (name: string | undefined) => { await updatePlugins(name, person).catch(fail); });
}

export function registerSkillsCommands(program: Command, person: PersonCheck = personConfirms): void {
  const skills = program.command("skills").description("List skills with their tier and source, review the ones waiting, sign them, add a Claude Code plugin");
  skills.command("list").description("Every skill AMC found here: loaded ones with their tier, the rest with why not").option("--json", "JSON output")
    .action((opts: { json?: boolean }) => { try { list(opts); } catch (error) { fail(error); } });
  skills.command("inbox").description("Skills waiting for a person's review (new, imported, written by an agent, quarantined)").option("--json", "JSON output")
    .action((opts: { json?: boolean }) => { try { list({ ...opts, inbox: true }); } catch (error) { fail(error); } });
  skills.command("review [name]").description("Read the skills that wait for you one after the other and say yes or no; with a name, only that one. --accept or --reject records your decision for that exact version")
    .option("--accept <digest>", "accept the version with this tree digest").option("--reject <digest>", "reject the version with this tree digest").option("--json", "JSON output")
    .action(async (name: string | undefined, opts: { accept?: string; reject?: string; json?: boolean }) => {
      if (name === undefined && (opts.accept ?? opts.reject) !== undefined) return fail(new Error("Name the skill: amc skills review <name> --accept <digest>"));
      await (name === undefined ? opts.json ? Promise.resolve(list({ json: true, inbox: true })) : reviewAll(person) : review(name, opts, person)).catch(fail);
    });
  skills.command("accept <names...>").description("Accept several skills at once, only where AMC read every file and found nothing")
    .action(async (names: string[]) => { await acceptMany(names, person).catch(fail); });
  skills.command("by-itself <on|off> [name]").description("Let an AI start skills by itself, or only when you type a name; for all skills, or for one")
    .action(async (choice: string, name: string | undefined) => { await byItself(choice, name, person).catch(fail); });
  skills.command("sign <name>").description("Write SKILL.sig.json over the skill's tree digest with your signing key")
    .requiredOption("--key <file>", "private key (PEM)").requiredOption("--pubkey <file>", "the matching public key (PEM)")
    .action(async (name: string, opts: { key: string; pubkey: string }) => { await sign(name, opts, person).catch(fail); });
  skills.command("add-plugin [path]").description("Add a Claude Code plugin from a local folder or from git; its skills need a review, its hooks and servers are not started")
    .option("--git <url>", "fetch the plugin from this https URL (no credentials, ssh or file URLs)").option("--commit <sha>", "with --git: the full 40-character commit id; without it, the newest version")
    .option("--json", "JSON output")
    .action(async (path: string | undefined, opts: AddPluginOptions) => { await addPlugin(path, opts, person).catch(fail); });
  registerSkillCarryCommands(skills, person, fail);
  skills.command("plugins").description("Show the added Claude Code plugins: where each came from, what works and what waits").option("--json", "JSON output")
    .action(async (opts: { json?: boolean }) => { await listPlugins(opts).catch(fail); });
  skills.command("plugin <off|on|remove> <name>").description("Switch an added Claude Code plugin off or on, or remove it")
    .action(async (what: string, name: string) => { await onePlugin(what, name, person).catch(fail); });
}
