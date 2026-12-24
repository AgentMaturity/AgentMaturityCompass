/**
 * Rules of Claude Code, Codex or another AMC folder that make AMC stricter. AMC reads the file that somebody chose, as
 * text, and shows each rule with what it becomes here. A rule that AMC cannot say in the same meaning gives none, and no
 * near one. What ran without a question there is counted and never brought along.
 */
import { lstatSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { commandRuleWords } from "../enforce/shellCommandJudge.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { closedNames, editClosedNames, globsFor } from "./closedNames.js";
import { commandRulesView, editCommandRule, entryFor } from "./commandRules.js";
import { closedIn } from "./keptNames.js";
import type { ListEdit, RuleSource } from "./listChange.js";
import { listNotTrusted, ListRefusal } from "./listRefusal.js";
import { redacted } from "./ruleControls.js";

export const IMPORT_BYTES = 256 * 1024;
/** ponytail: 200 rules of one file. Who has more brings the rest from a second file. */
const MOST = 200;
const NO_RULE = "AMC has no rule for this.", ONLY_LISTED = "This needs no rule. Agents here open only the sites on the list.", OUTSIDE = "This needs no rule. An AI does not leave the folder here.";
const EXACT = "It stops exactly this command. A rule here stops every command that begins with these words, so write it yourself if you want that.";

/** A rule of the other tool, as AMC read it. */
type Said = { readonly list: "never" | "always" | "closed"; readonly text: string } | { readonly why: string };
interface Line { readonly from: string; readonly said: Said }
interface Read { readonly lines: readonly Line[]; readonly allowed: number }

export interface BroughtRule {
  /** What goes back with the tick: the kind and the words of the rule here. */
  readonly id: string;
  readonly list: "never" | "always" | "closed"; readonly text: string;
  /** The rule as it stands in the other file. */
  readonly from: string;
}
export interface Brought {
  readonly file: string; readonly sha256: string;
  readonly rules: readonly BroughtRule[];
  /** Rules without one here, each with the reason. */
  readonly without: readonly { readonly from: string; readonly why: string }[];
  /** Rules that this folder has already. */
  readonly had: number;
  /** Commands that ran without a question there. */
  readonly allowed: number;
}
const refuse = (message: string): never => { throw new ListRefusal("NOT_POSSIBLE", message); };

/* ── Claude Code: settings.json ── */

function claudeRule(rule: string, list: "never" | "always"): Said {
  const [, tool, inside] = /^([A-Za-z_]\w*)(?:\(([\s\S]*)\))?$/.exec(rule.trim()) ?? [];
  if (tool === "Bash" && inside !== undefined) {
    // "git push:*" and "git push *" both hold for git push and all that follows it. A star anywhere else says something AMC cannot say.
    const words = /^(.*?)(?::\*| \*)$/.exec(inside)?.[1];
    return words !== undefined && words !== "" && !words.includes("*") ? { list, text: words } : { why: words === undefined && !inside.includes("*") ? EXACT : NO_RULE };
  }
  if (tool === "WebFetch" || tool === "WebSearch") return { why: ONLY_LISTED };
  if (tool !== "Read" || inside === undefined || list === "always") return { why: NO_RULE };
  if (/^(?:~|\/\/|\.\.\/)/.test(inside)) return { why: OUTSIDE };
  // One leading slash is the folder of the settings file, which AMC does not know.
  return inside.startsWith("/") ? { why: NO_RULE } : { list: "closed", text: inside.replace(/^\.\//, "").replace(/^\*\*\//, "") };
}

function claudeRules(text: string): Read {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return refuse("AMC cannot read this file. Choose settings.json of Claude Code, or a file with the ending .rules of Codex."); }
  const rules = (parsed as { permissions?: Record<string, unknown> } | null)?.permissions ?? {};
  const of = (name: string): unknown[] => Array.isArray(rules[name]) ? rules[name] : [];
  const lines = (name: string, list: "never" | "always"): Line[] => of(name).map((rule) => ({ from: `${name}: ${String(rule)}`, said: typeof rule === "string" ? claudeRule(rule, list) : { why: NO_RULE } }));
  return { lines: [...lines("deny", "never"), ...lines("ask", "always")], allowed: of("allow").filter((rule) => typeof rule === "string" && rule.startsWith("Bash")).length };
}

/* ── Codex: a file with prefix_rule(...) lines. It is a program there. Here it is text, and nothing in it runs. ── */

const STRING = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'`;
const CALL = new RegExp(String.raw`(?<![\w.])prefix_rule\s*\(((?:[^()"']|${STRING})*)\)`, "g");
/** The text without remarks. A # inside quotes stays. */
const withoutRemarks = (text: string): string => text.replace(new RegExp(`${STRING}|#[^\\n]*`, "g"), (one) => one.startsWith("#") ? "" : one);

/** The plain values of `name = value, …`, or null when something else stands there. */
function values(inside: string): ReadonlyMap<string, unknown> | null {
  const tokens = inside.match(new RegExp(String.raw`${STRING}|\w+|[=[\],]|\S`, "g")) ?? [], found = new Map<string, unknown>();
  for (let at = 0; at < tokens.length;) {
    const name = tokens[at]!;
    if (!/^[a-z_]+$/.test(name) || tokens[at + 1] !== "=") return null;
    let depth = 0, said = "";
    for (at += 2; at < tokens.length && !(depth === 0 && tokens[at] === ","); at += 1) {
      const token = tokens[at]!;
      depth += token === "[" ? 1 : token === "]" ? -1 : 0;
      if (token === "," && tokens[at + 1] === "]") continue; // a comma after the last entry
      if (token.startsWith("'") && token.includes("\\")) return null;
      said += token.startsWith("'") ? JSON.stringify(token.slice(1, -1)) : token;
    }
    try { found.set(name, JSON.parse(said)); } catch { return null; }
    at += 1;
  }
  return found;
}
const isWord = (one: unknown): one is string => typeof one === "string" && one !== "";

function codexRule(inside: string): Said | "allowed" {
  const said = values(inside), pattern = said?.get("pattern"), decision = said?.get("decision") ?? "allow";
  if (said === null || said === undefined || !Array.isArray(pattern) || pattern.length === 0) return { why: NO_RULE };
  if (decision === "allow") return "allowed";
  if (decision !== "forbidden" && decision !== "prompt") return { why: NO_RULE };
  if (!pattern.every(isWord)) return { why: "It names several commands in one line. Write each of them by itself." };
  const text = pattern.join(" "), words = commandRuleWords(text);
  return words?.length === pattern.length && words.every((word, index) => word === pattern[index]) ? { list: decision === "forbidden" ? "never" : "always", text } : { why: NO_RULE };
}

function codexRules(text: string): Read {
  const plain = withoutRemarks(text), lines: Line[] = [];
  let allowed = 0;
  for (const [whole, inside] of plain.matchAll(CALL)) {
    const said = codexRule(inside!);
    if (said === "allowed") allowed += 1; else lines.push({ from: whole, said });
  }
  const rest = plain.replace(CALL, "").split("\n").map((line) => line.trim()).filter((line) => /[\w([{]/.test(line));
  return { allowed, lines: [...lines, ...rest.map((from) => ({ from, said: { why: "This line is no plain rule. AMC runs no code from a file." } }))] };
}

/* ── What it means here ── */

/** The rules beside those of this folder. A rule that stands here already is only counted. */
function beside(workspace: string, file: string, sha256: string, { lines, allowed }: Read): Brought {
  const { config } = loadVerifiedToolsConfigSnapshot(workspace);
  if (config === null) throw new ListRefusal("RULES_NOT_TRUSTED", listNotTrusted(workspace));
  const off = !config.tools.allowedTools.some(({ name }) => name === "bash"), files = closedNames(config) !== null, closed = closedIn(config), { never, always } = commandRulesView(workspace, config);
  const rules = new Map<string, BroughtRule>(), without: { from: string; why: string }[] = [];
  let had = 0;
  for (const { from: raw, said } of lines) {
    const line = redacted(raw.replace(/\s+/g, " ").trim()), from = line.length > 200 ? `${line.slice(0, 200)} ...` : line;
    if ("why" in said) { without.push({ from, why: said.why }); continue; }
    try {
      if (said.list === "closed") {
        if (!files) refuse("No tool for files is on here, so there is nothing to close.");
        if (closed.includes(globsFor(workspace, said.text)[0]!)) { had += 1; continue; }
      } else {
        if (off) refuse("Commands are off in this folder, so no command runs.");
        entryFor(said.list, said.text);
        const words = said.text.trim().replace(/\s+/g, " ");
        if (said.list === "never" ? never.some((one) => one.words === words) : always.includes(words)) { had += 1; continue; }
      }
    } catch (error) { if (!(error instanceof ListRefusal)) throw error; without.push({ from, why: error.message }); continue; }
    const text = said.text.trim().replace(/\s+/g, " "), id = `${said.list} ${text}`;
    if (!rules.has(id)) rules.set(id, { id, list: said.list, text, from });
  }
  return { file, sha256, rules: [...rules.values()].slice(0, MOST), without: without.slice(0, MOST), had, allowed };
}

/** The rules in the text of one file. `name` is only its name: its ending says whose file it is. */
export function rulesInFile(workspace: string, name: string, text: string): Brought {
  if (Buffer.byteLength(text) > IMPORT_BYTES) refuse("This file is larger than 256 KB. AMC does not read it.");
  return beside(workspace, basename(name.replaceAll("\\", "/")).slice(0, 120), sha256Hex(text), /\.rules$/i.test(name) ? codexRules(text) : claudeRules(text));
}

function amcRules(workspace: string, folder: string): Brought {
  const { config, digestSha256 } = loadVerifiedToolsConfigSnapshot(folder);
  if (config === null || digestSha256 === null) return refuse("Nobody signed the rules of that folder, so AMC takes nothing from them.");
  const { never, byHand, always, skip } = commandRulesView(folder, config), closed = closedNames(config);
  const line = (list: "never" | "always" | "closed", title: string) => (text: string): Line => ({ from: `${title}: ${text}`, said: { list, text } });
  return beside(workspace, ".amc/tools.yaml", digestSha256, { allowed: skip.length, lines: [...never.map(({ words }) => words).map(line("never", "Never")), ...always.map(line("always", "Always asks")),
    ...(closed?.own ?? []).map(line("closed", "Closed")), ...[...byHand, ...(closed?.byHand ?? [])].map((from) => ({ from, said: { why: "Somebody wrote it by hand there. Copy it by hand." } }))] });
}

/** The places in a chosen folder where the two tools keep their rules. AMC looks at no other file, and follows no link. */
const PLACES = ["settings.json", "settings.local.json", ".claude/settings.json", ".claude/settings.local.json"], RULES = ["rules", ".codex/rules"];

/** A file or a folder that somebody named in the terminal. */
export function rulesAt(workspace: string, path: string): Brought[] {
  const stat = lstatSync(path, { throwIfNoEntry: false }), read = (root: string, file: string): Brought[] => {
    let bytes: Buffer | null;
    try { bytes = readContainedOrNull(root, file, IMPORT_BYTES); } catch { return refuse(`AMC cannot read ${file} there. It is larger than 256 KB, or a link.`); }
    return bytes === null ? [] : [rulesInFile(workspace, file, bytes.toString("utf8"))];
  };
  if (stat?.isFile()) return read(dirname(path), basename(path));
  if (!stat?.isDirectory()) return refuse("There is no such file or folder. AMC follows no link.");
  if (lstatSync(join(path, ".amc/tools.yaml"), { throwIfNoEntry: false })) return [amcRules(workspace, path)];
  const listed = RULES.flatMap((folder) => lstatSync(join(path, folder), { throwIfNoEntry: false })?.isDirectory() ? readdirSync(join(path, folder)).filter((name) => name.endsWith(".rules")).sort().slice(0, 20).map((name) => `${folder}/${name}`) : []);
  const found = [...PLACES, ...listed].flatMap((file) => read(path, file));
  return found.length > 0 ? found : refuse("AMC found no rules in this folder. Name the file: settings.json of Claude Code, or a file with the ending .rules of Codex.");
}

/** The ticked rules as one change for `changeList`. */
export function broughtChange(workspace: string, brought: readonly Brought[], picked: readonly string[]): { readonly edit: ListEdit; readonly from: readonly RuleSource[] } {
  const chosen = brought.map(({ file, sha256, rules }) => ({ file, sha256, rules: rules.filter(({ id }) => picked.includes(id)) })).filter(({ rules }) => rules.length > 0), all = chosen.flatMap(({ rules }) => rules);
  if (!picked.every((id) => all.some((rule) => rule.id === id))) throw new ListRefusal("RULES_CHANGED", "The rules changed. Look at them again.");
  return { from: chosen.map(({ file, sha256, rules }) => ({ file, sha256, rules: rules.length })),
    edit: (document, now) => all.reduce((list, { list: kind, text }) => (kind === "closed" ? editClosedNames(workspace, { name: text, on: true }) : editCommandRule(workspace, { list: kind, text, on: true }))(document, list) as ToolsConfig, now) };
}
