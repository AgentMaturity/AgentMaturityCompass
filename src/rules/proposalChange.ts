/**
 * Rules out of the sentences in AGENTS.md and CLAUDE.md. A sentence gives a stricter rule or none: a command that never
 * runs, or one that always asks. AMC shows each sentence beside its rule and ticks none. An owner ticks and signs, and
 * the signed row names the file, the line and the fingerprint of the file, not the sentence.
 */
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { folderContentVerdict } from "../security/workspaceTrust.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { commandRulesView, editCommandRule, entryFor } from "./commandRules.js";
import { ListRefusal, type ListEdit, type RuleSource } from "./listChange.js";
import { buildRuleCoverage, ruleId, workspaceRuleStatements } from "./ruleCoverage.js";
import { PROPOSE_CAP, proposeRuleEntries } from "./ruleProposal.js";

const TRUST_FIRST = "Trust this folder first. AMC does not read its instructions before that. In a terminal: amc trust workspace.", MOVED = "The file changed. Look at the sentences again.";
/** ponytail: 50 sentences without a rule are enough to read. The page says how many more there are. */
const SHOWN = 50;
const NO_RULE = { no_target: "AMC found no command in it.", not_prohibition: "It does not say never, do not or ask before.", path: "It is about a file, and not about a command.",
  condition: "It holds only under a condition. A rule has no condition." } as const;
const SOMETIMES = "It names a case, for example production. A rule holds in every case.", SITE = "It is about a web site. You choose the sites under Open web pages.";

interface Sentence { readonly file: string; readonly line: number; readonly text: string }
export interface ReadySentence extends Sentence {
  readonly id: string;
  /** The fingerprint of the file as the owner saw it. It goes back with the tick. */
  readonly sha256: string;
  readonly list: "never" | "always";
  readonly commands: readonly string[];
}
export interface SentencesView {
  /** Why AMC does not read the sentences now, or null. */
  readonly refusal: string | null;
  readonly ready: readonly ReadySentence[];
  /** Sentences that give a rule and did not fit into one go. */
  readonly later: number;
  readonly without: readonly (Sentence & { readonly why: string })[];
  readonly more: number;
}
const nothing = (refusal: string): SentencesView => ({ refusal, ready: [], later: 0, without: [], more: 0 });

/** Why this command cannot stand in the list, or null. */
function unfit(list: "never" | "always", command: string): string | null {
  try { entryFor(list, command); return null; } catch (error) { if (error instanceof ListRefusal) return error.message; throw error; }
}

/** Every sentence with its rule, or with the reason why it has none. Reads only. */
export function ruleSentences(workspace: string): SentencesView {
  if (!folderContentVerdict(workspace).loaded) return nothing(TRUST_FIRST);
  const { config } = loadVerifiedToolsConfigSnapshot(workspace), proposal = proposeRuleEntries(workspace);
  if (config === null || proposal.status !== "assessed") return nothing("AMC cannot read the list of tools now. Look at it first: amc tools verify.");
  if (!config.tools.allowedTools.some(({ name }) => name === "bash")) return nothing("Commands are off in this folder, so no command runs.");
  const coverage = buildRuleCoverage(workspace, { candidateConfig: config }), prints = new Map(coverage.files.map(({ path, sha256 }) => [path, sha256])), { always } = commandRulesView(workspace, config);
  const asking = new Map(workspaceRuleStatements(workspace).statements.filter((one) => one.ruleWord === "ask before" && one.targetKind === "command" && !one.cannotSee).map((one) => [ruleId(one), one.targets]));
  const ready: ReadySentence[] = [], without: (Sentence & { readonly why: string })[] = [], shown = new Set<string>();
  const add = ({ id, file, line, text }: Sentence & { readonly id: string }, list: "never" | "always", commands: readonly string[]): void => {
    const why = commands.map((command) => unfit(list, command)).find((one) => one !== null), sha256 = prints.get(file);
    if (shown.has(id) || sha256 === undefined) return; // the same sentence twice in one file is one rule
    shown.add(id);
    if (why === undefined) ready.push({ id, file, line, text, sha256, list, commands }); else without.push({ file, line, text, why });
  };
  for (const one of proposal.sentences) {
    if (one.result === "proposed") add(one, "never", one.targets.filter((_, index) => one.patterns[index] !== null));
    else without.push({ file: one.file, line: one.line, text: one.text, why: one.kind === "host" ? SITE : one.targets.map((target) => unfit("never", target)).find((why) => why !== null) ?? "AMC cannot write this as a rule." });
  }
  for (const one of coverage.sentences) {
    const asks = asking.get(one.id)?.filter((command) => !always.includes(command));
    if (asks !== undefined) { if (asks.length > 0) add(one, "always", asks); }
    else if (one.notChecked !== undefined || one.setAsideWord) without.push({ file: one.file, line: one.line, text: one.text, why: one.notChecked === undefined ? SOMETIMES : NO_RULE[one.notChecked] });
  }
  return { refusal: null, ready: ready.slice(0, PROPOSE_CAP), later: proposal.notHandled.overCap + Math.max(0, ready.length - PROPOSE_CAP), without: without.slice(0, SHOWN), more: Math.max(0, without.length - SHOWN) };
}

/** The ticked sentences as one change for `changeList`. A sentence or a file that is not the one the owner saw stops all of it. */
export function sentenceChange(workspace: string, picked: readonly Pick<ReadySentence, "id" | "sha256">[]): { readonly edit: ListEdit; readonly from: readonly RuleSource[] } {
  const { refusal, ready } = ruleSentences(workspace);
  if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", refusal);
  const chosen = picked.map(({ id, sha256 }) => {
    const one = ready.find((sentence) => sentence.id === id);
    if (one?.sha256 !== sha256) throw new ListRefusal("RULES_CHANGED", MOVED);
    return one;
  });
  return { from: chosen.map(({ file, line, sha256 }) => ({ file, line, sha256 })),
    edit: (document, now) => chosen.flatMap(({ list, commands }) => commands.map((text) => ({ list, text, on: true })))
      .reduce((list, rule) => editCommandRule(workspace, rule)(document, list) as ToolsConfig, now) };
}
