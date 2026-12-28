/**
 * "Checks after a change": commands such as `npm test` that AMC runs after an answer that changed files. They stand in the
 * signed list (`tools.afterEdits`), so this form, `/checks` and "Run my checks" on the page Changes hold the same ones.
 */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { YAMLSeq, type Document } from "yaml";
import { freezeNativeValidationPlan, validCheckFix } from "../agent/nativeValidation.js";
import { filesRun } from "../agent/verifyWatch.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { pathGlobProblem } from "../skills/skillPathGlob.js";
import { suggestChecks, tellsWhenDone, type CheckSuggestion } from "../toolhub/checkSuggestions.js";
import { commandVerdict } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { canonicalize } from "../utils/json.js";
import { CHECK_MS, type Check } from "./checkWords.js";
import { ListRefusal, type ListEdit } from "./listChange.js";
import { byName } from "./ruleWords.js";

type AfterEdits = NonNullable<ToolsConfig["tools"]["afterEdits"]>;
type Mutable<T> = { -readonly [K in keyof T]?: T[K] | undefined };
/** The order in which they run. When one fails, the later kinds wait. */
export const CHECK_KINDS = ["static", "runtime", "system"] as const;
type CheckKind = typeof CHECK_KINDS[number];
const MOST = 8, MOST_NAMES = 32;
/** Where projects usually keep their tests. */
const TEST_FILES = ["**/*.test.*", "**/*.spec.*", "**/test_*.py", "**/*_test.*", "test/**", "tests/**"];

const no = (message: string): ListRefusal => new ListRefusal("NOT_POSSIBLE", message);
const COMMANDS_OFF = "A check is a command, and commands are off in this folder. Let agents run commands first.";
const NOT_ALLOWED = "The rules of this folder do not allow this command, so it cannot be a check. The page What an AI may do shows the rules, under Run commands.";
const FIRST = "First add a check.";

interface CheckInput { readonly command: string; readonly title?: string | undefined; readonly kind?: CheckKind | undefined; readonly minutes?: number | undefined; readonly fix?: string | undefined }
export type CheckEdit = { readonly keep: readonly CheckInput[]; /** The check that this one takes the place of. */ readonly instead?: string | undefined } | { readonly remove: string }
  | { readonly before: boolean } | { readonly tests: boolean } | { readonly watch: { readonly name: string; readonly on: boolean } };

export interface MyChecksView {
  readonly checks: readonly { readonly id: string; readonly title: string; readonly command: string; readonly kind: CheckKind; readonly seconds: number; readonly fix: string | null; readonly allowed: boolean; /** Compares one file, and only the list itself can change it. */ readonly byHand: boolean }[];
  readonly before: boolean;
  /** The files whose change AMC tells, as the list names them. */
  readonly watch: readonly string[];
  /** The same files with where each one comes from, and those that a check runs. Empty while the list names none. No name: AMC cannot tell which files this check runs. */
  readonly compared: readonly { readonly name: string | null; readonly from: "usual" | "owner" | "check"; readonly check: string | null }[];
  /** Why no check can run here, or null. */
  readonly refusal: string | null;
  /** One of them can say that work is done. What only tidies the files passes at any time. */
  readonly tells: boolean;
}
function comparedIn({ checks, watch }: AfterEdits): MyChecksView["compared"] {
  if (watch === undefined) return [];
  const named = [...new Set([...watch.paths ?? [], ...watch.tests ?? []])];
  const run = checks.filter(({ command }) => !byHand(command)).flatMap(({ title, command }) => { const names = filesRun(command); return (names.length === 0 ? [null] : names).map((name) => ({ name, from: "check" as const, check: title })); });
  return [...named.map((name) => ({ name, from: TEST_FILES.includes(name) ? "usual" as const : "owner" as const, check: null })),
    ...run.filter(({ name }, at) => name === null || !named.includes(name) && run.findIndex((one) => one.name === name) === at)];
}
const byHand = (command: string): boolean => command.startsWith("amc:");
const allowed = (list: ToolsConfig, command: string, timeoutMs = CHECK_MS): boolean => { const bash = byName(list).get("bash"); return bash !== undefined && commandVerdict(bash, { command, timeoutMs }).ok; };

export function myChecksView(list: ToolsConfig): MyChecksView {
  const { afterEdits } = list.tools, { checks = [], baseline = false, watch } = afterEdits ?? {};
  return { checks: checks.map(({ id, title, command, timeoutMs = CHECK_MS, layer, fix }) => ({ id, title, command, kind: layer ?? "runtime", seconds: Math.ceil(timeoutMs / 1_000), fix: fix ?? null, allowed: byHand(command) || allowed(list, command, timeoutMs), byHand: byHand(command) })),
    before: baseline, watch: [...watch?.paths ?? [], ...watch?.tests ?? []], compared: afterEdits === undefined ? [] : comparedIn(afterEdits), refusal: byName(list).has("bash") ? null : COMMANDS_OFF, tells: tellsWhenDone(checks) };
}

export interface FoundChecks {
  readonly found: readonly { readonly command: string; readonly kind: CheckKind; /** What the project puts behind this name now. Shown only. */ readonly script: string | null; readonly from: string; /** Why no form ticks it beforehand. */ readonly note?: string }[];
  /** Found too, and the rules of the folder do not let them run. */
  readonly refused: readonly string[];
}
const KIND_OF: Readonly<Record<string, CheckKind>> = { test: "runtime", build: "system" };
/** What the files of the project name as their checks. The commands come from a fixed table of AMC, never from a file. */
export function findChecks(workspace: string): FoundChecks {
  const { suggestions } = suggestChecks(workspace), kept = new Set(suggestions.filter(({ preflight }) => preflight?.ok === true));
  return { found: [...kept].map(foundAs), refused: suggestions.filter((one) => !kept.has(one)).map(({ command }) => command) };
}
export const foundAs = ({ id, command, source, note, shownPre, shownScript, shownPost }: CheckSuggestion): FoundChecks["found"][number] => ({ command, kind: KIND_OF[id] ?? "static", from: source, ...(note === undefined ? {} : { note }),
  script: [shownPre, shownScript, shownPost].filter(Boolean).map((text) => redactSecrets(text!, () => "…").redacted).join(" && ") || null });

const PLAIN = /^[^\x00-\x1f\x7f\u2028\u2029]+$/;
function checkOf(workspace: string, now: ToolsConfig, input: CheckInput, others: readonly Check[], was: Check | undefined): Check {
  const command = input.command.trim(), title = input.title?.trim() || command.slice(0, 160), fix = input.fix?.trim() || undefined;
  if (!PLAIN.test(command) || command.length > 1_000) throw no("Type one command in one line, for example npm test.");
  if (byHand(command)) throw no("Type a command, for example npm test.");
  if (!PLAIN.test(title) || title.length > 160) throw no("A name has one line and 160 letters at most.");
  if (fix !== undefined && !validCheckFix(fix)) throw no("The hint has one line and 500 letters at most.");
  if (!byName(now).has("bash")) throw no(COMMANDS_OFF);
  // Another time than whole minutes, written by hand, stays while the person leaves the minutes as they are.
  const ms = was !== undefined && Math.ceil((was.timeoutMs ?? CHECK_MS) / 60_000) === input.minutes ? was.timeoutMs ?? CHECK_MS : (input.minutes ?? 2) * 60_000;
  if (!Number.isInteger(ms) || ms < 1 || ms > 600_000) throw no("A check takes from 1 to 10 minutes.");
  if (!allowed(now, command, ms)) throw no(NOT_ALLOWED);
  if (others.some((one) => one.command === command || one.title === title)) throw no(`${title} is on the list already.`);
  return { id: was?.id ?? idOf(workspace, command, others), title, command, timeoutMs: ms, layer: input.kind ?? was?.layer ?? "runtime", ...(fix === undefined ? {} : { fix }) };
}
/** The name in the record. For a command that AMC finds by itself it is the one that `amc tools checks suggest` uses. */
function idOf(workspace: string, command: string, others: readonly Check[]): string {
  const start = suggestChecks(workspace).suggestions.find((one) => one.command === command)?.id ?? (command.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "check");
  let id = start;
  for (let at = 2; others.some((one) => one.id === id); at += 1) id = `${start}-${at}`;
  return id;
}

/** A file, a folder, or a pattern below this folder. */
function placeOf(workspace: string, text: string): string {
  const name = text.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!PLAIN.test(name) || name.startsWith("/") || name.startsWith("~") || /^[A-Za-z]:/.test(name) || name.split("/").some((part) => part === ".." || part === "." || part === "")) throw no("Name a file or a folder inside this folder, for example tests.");
  let folder = false;
  try { folder = lstatSync(join(workspace, name)).isDirectory(); } catch { /* A pattern, or a file that comes later. */ }
  const place = folder ? `${name}/**` : name;
  if (pathGlobProblem(place) !== null) throw no("This name is too long, or it has too many stars.");
  return place;
}

function changed(workspace: string, now: ToolsConfig, was: AfterEdits | undefined, edit: CheckEdit): Mutable<AfterEdits> | undefined {
  const checks = was?.checks ?? [];
  if ("keep" in edit) {
    const old = edit.instead === undefined ? undefined : checks.find(({ id }) => id === edit.instead);
    if (edit.instead !== undefined && (old === undefined || edit.keep.length !== 1)) throw new ListRefusal("RULES_CHANGED", "This check is no longer on the list. Open the page again.");
    let next: readonly Check[] = checks;
    for (const input of edit.keep) next = old === undefined ? [...next, checkOf(workspace, now, input, next, undefined)] : next.map((one) => one === old ? checkOf(workspace, now, input, checks.filter((other) => other !== old), old) : one);
    if (next.length > MOST) throw no("Eight checks at most.");
    const rank = ({ layer }: Check): number => CHECK_KINDS.indexOf(layer ?? "runtime");
    return { ...was, checks: [...next].sort((a, b) => rank(a) - rank(b)) };
  }
  if (was === undefined) throw no(FIRST);
  if ("remove" in edit) {
    const left = checks.filter(({ id }) => id !== edit.remove);
    return left.length === 0 ? undefined : { ...was, checks: left }; // the list of the file cannot be empty
  }
  if ("before" in edit) return { ...was, baseline: edit.before ? true : undefined };
  const { paths = [], tests = [] } = was.watch ?? {};
  let next = { paths, tests };
  if ("tests" in edit) next = edit.tests ? { paths, tests: [...new Set([...tests, ...TEST_FILES])] } : { paths: [], tests: [] };
  else {
    const name = !edit.watch.on && [...paths, ...tests].includes(edit.watch.name) ? edit.watch.name : placeOf(workspace, edit.watch.name);
    next = edit.watch.on ? { paths, tests: [...new Set([...tests, ...(paths.includes(name) ? [] : [name])])] } : { paths: paths.filter((one) => one !== name), tests: tests.filter((one) => one !== name) };
  }
  if (next.paths.length > MOST_NAMES || next.tests.length > MOST_NAMES) throw no("The list holds 32 names at most.");
  return { ...was, watch: next.paths.length + next.tests.length === 0 ? undefined : { ...(next.paths.length > 0 ? { paths: next.paths } : {}), ...(next.tests.length > 0 ? { tests: next.tests } : {}) } };
}

const AT = ["tools", "afterEdits"];
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
/** The line of a check that stays keeps its remarks in the file. */
function writeChecks(document: Document, was: readonly Check[], next: readonly Check[]): void {
  const line = document.getIn([...AT, "checks"]);
  if (!(line instanceof YAMLSeq) || line.items.length !== was.length) return document.setIn([...AT, "checks"], document.createNode(plain(next)));
  const nodes = [...line.items];
  line.items = next.map((check) => { const at = was.findIndex((one) => canonicalize(one) === canonicalize(check)); return at < 0 ? document.createNode(plain(check)) : nodes[at]; });
}

export const editMyChecks = (workspace: string, edit: CheckEdit): ListEdit => (document, now) => {
  const was = now.tools.afterEdits, made = changed(workspace, now, was, edit), next = made === undefined ? undefined : plain(made) as AfterEdits;
  if (canonicalize(next ?? null) === canonicalize(was ?? null)) throw new ListRefusal("NOTHING_TO_CHANGE", "The list says this already.");
  if (next === undefined) document.deleteIn(AT);
  else if (was === undefined) document.setIn(AT, document.createNode(next));
  else for (const key of ["checks", "baseline", "watch"] as const) {
    if (canonicalize(next[key] ?? null) === canonicalize(was[key] ?? null)) continue;
    if (next[key] === undefined) document.deleteIn([...AT, key]);
    else if (key === "checks") writeChecks(document, was.checks, next.checks);
    else document.setIn([...AT, key], document.createNode(next[key]));
  }
  // The same look that the engine takes before it uses the list.
  if (next !== undefined) try { freezeNativeValidationPlan({ configSha256: "0".repeat(64), checks: next.checks.map((check) => ({ ...check, timeoutMs: check.timeoutMs ?? CHECK_MS })) }); }
  catch { throw no("AMC cannot run this list of checks. Look at the names and the commands."); }
  const version = next?.watch !== undefined && now.tools.version < 3 ? 3 : now.tools.version;
  if (version !== now.tools.version) document.setIn(["tools", "version"], version);
  const { afterEdits: _was, ...tools } = now.tools;
  return { tools: { ...tools, version, ...(next === undefined ? {} : { afterEdits: next }) } };
};
