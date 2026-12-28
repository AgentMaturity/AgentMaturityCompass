/** The checks of a folder in words, for the page, the signed row of a change and the points that get less strict. */
import { filesRun } from "../agent/verifyWatch.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { canonicalize } from "../utils/json.js";

type AfterEdits = NonNullable<ToolsConfig["tools"]["afterEdits"]>;
export type Check = AfterEdits["checks"][number];
/** What the engine takes when the list names no time. */
export const CHECK_MS = 120_000;

const minutes = (ms: number): string => ms < 60_000 ? `${Math.ceil(ms / 1_000)} seconds` : Math.ceil(ms / 60_000) === 1 ? "1 minute" : `${Math.ceil(ms / 60_000)} minutes`;
const KIND = { static: "looks at the text or tidies it", runtime: "runs the tests", system: "runs everything" } as const;
const named = ({ title, command }: Check): string => title === command ? command : `${title} (${command})`;
/** Everything that the owner signs with one check. */
const whole = (check: Check): string => `${named(check)}. It ${KIND[check.layer ?? "runtime"]} and takes at most ${minutes(check.timeoutMs ?? CHECK_MS)}.${check.fix === undefined ? "" : ` When it fails, the AI reads: ${check.fix}`}`;
const same = (a: unknown, b: unknown): boolean => canonicalize(a ?? null) === canonicalize(b ?? null);
const watched = ({ checks, watch }: Partial<AfterEdits> = {}): string[] => watch === undefined ? [] : [...new Set([...watch.paths ?? [], ...watch.tests ?? [], ...(checks ?? []).flatMap(({ command }) => filesRun(command))])];

/** Of a name that a check runs too, or that stands on the list twice. */
const SAME_FILES = "AMC tells you about the same files as before.";

/** What one list checks that the other does not. */
export function checkChange({ tools: { afterEdits: before } }: ToolsConfig, { tools: { afterEdits: after } }: ToolsConfig): string[] {
  if (same(before, after)) return [];
  const old = before?.checks ?? [], now = after?.checks ?? [], [had, has] = [watched(before), watched(after)];
  const more = has.filter((name) => !had.includes(name)), less = had.filter((name) => !has.includes(name));
  const lines = [
    ...now.flatMap((check) => { const was = old.find(({ id }) => id === check.id); return was === undefined ? [`AMC runs a check after each answer that changed files: ${whole(check)}`] : same(was, check) ? [] : [`The check ${named(was)} changes. From now on: ${whole(check)}`]; }),
    ...old.filter(({ id }) => !now.some((check) => check.id === id)).map((check) => `AMC no longer runs this check: ${named(check)}.`),
    ...((before?.baseline === true) === (after?.baseline === true) ? [] : [after?.baseline === true ? "AMC also runs the checks once before the first change of an answer, so the AI knows what failed already." : "AMC no longer runs the checks before the first change of an answer."]),
    ...(more.length > 0 ? [`AMC tells you when an answer changes these files: ${more.join(", ")}.`] : []), ...(less.length > 0 ? [`AMC no longer tells you when an answer changes these files: ${less.join(", ")}.`] : [])
  ];
  return lines.length > 0 ? lines : [same(before?.watch, after?.watch) ? "The order of the checks changes." : SAME_FILES];
}

/** A point of `configWeakenings.tools` about the checks. Adding one is never such a point. */
export function checkWeaker(point: string, before: ToolsConfig, after: ToolsConfig): string {
  const part = /^tools: afterEdits(?:\.(\w+))?/.exec(point)?.[1], words = checkChange(before, after).filter((line) => /no longer|changes\. From/.test(line));
  const own = part === "checks" ? words.filter((line) => /^The check |runs this check/.test(line)) : part === "baseline" ? words.filter((line) => line.includes("before the first")) : part === "watch" ? words.filter((line) => line.includes("tells you")) : words;
  return own.length > 0 ? own.join(" ") : part === "watch" ? SAME_FILES : point;
}

/** What it means to add one. The owner reads it beside the change. */
export const aboutChecks = (before: ToolsConfig, after: ToolsConfig): string | null => (after.tools.afterEdits?.checks ?? []).some((check) => !(before.tools.afterEdits?.checks ?? []).some((was) => same(was, check)))
  ? "A check runs under the same rules as a command of the AI. It can change files in this folder, and AMC asks you first when commands ask here. When a check fails, the AI gets one more try." : null;
