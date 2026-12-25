import { sha256Hex } from "../utils/hash.js";
import type { NativeCommandHookEvent, NativeCommandHookHandler } from "./nativeCommandHookConfig.js";

/**
 * HP-28: one signed evidence row per command-hook run, and how `amc session show` reads them back.
 *
 * A row names the event, the handler (`<event> #<n>` and the digest of its command line), what it decided, the answers
 * AMC did not honour (`allow`, `approve`), its exit, how it ended and how long it took. It never carries argument values,
 * the prompt, or the hook's own text (a hook can echo arguments into its reason or stderr). `not-run` rows say why a
 * file's hooks did not run (not trusted on this machine, invalid, or a bound file changed).
 */
const HOOK_RUN_AUDIT = "NATIVE_COMMAND_HOOK_RUN";
export type HookRunRecorder = (row: Record<string, unknown>) => unknown;

interface RunLike {
  readonly handler: NativeCommandHookHandler;
  readonly decision: string;
  readonly ignored: readonly string[];
  readonly exitCode: number | null;
  readonly terminatedBy: string | null;
  readonly durationMs: number;
}

export function hookRunRow(event: NativeCommandHookEvent, hooksSha256: string | null, run: RunLike | { readonly code: string; readonly decision: string },
  extra: Record<string, unknown>): Record<string, unknown> {
  const head = { schemaVersion: "2026-11-24", auditType: HOOK_RUN_AUDIT, event, hooksSha256 };
  if (!("handler" in run)) return { ...head, hook: null, commandSha256: null, decision: run.decision, code: run.code, ignored: [], ...extra };
  return { ...head, hook: `${event} #${run.handler.index}`, commandSha256: sha256Hex(JSON.stringify(run.handler.argv)), decision: run.decision,
    ignored: [...run.ignored], exitCode: run.exitCode, terminatedBy: run.terminatedBy, durationMs: run.durationMs, ...extra };
}

export interface HookRunView {
  readonly event: string;
  readonly hook: string | null;
  readonly commandSha256: string | null;
  readonly decision: string;
  readonly ignored: readonly string[];
  readonly code: string | null;
  readonly exitCode: number | null;
  readonly durationMs: number | null;
  readonly toolName: string | null;
  readonly preApproval: boolean | null;
  /** A hook that the person keeps for all folders. Absent for the ones of the folder. */
  readonly everywhere?: true;
}

const str = (value: unknown): string | null => typeof value === "string" ? value.replace(/[^\x20-\x7e]/g, "?").slice(0, 200) : null;
const num = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;

/** Every hook-run row of a session, in order, as plain fields (the `--json` view). */
export function projectHookRuns(events: readonly { readonly event_type: string; readonly meta_json: string | null }[]): readonly HookRunView[] {
  const runs: HookRunView[] = [];
  for (const row of events) {
    if (row.event_type !== "audit" || row.meta_json === null || !row.meta_json.includes(HOOK_RUN_AUDIT)) continue;
    let meta: Record<string, unknown>;
    try { meta = JSON.parse(row.meta_json) as Record<string, unknown>; } catch { continue; } // counted by unreadableHookRows
    if (meta.auditType !== HOOK_RUN_AUDIT) continue;
    runs.push({ event: str(meta.event) ?? "unknown", hook: str(meta.hook), commandSha256: str(meta.commandSha256), decision: str(meta.decision) ?? "unknown",
      ignored: Array.isArray(meta.ignored) ? meta.ignored.flatMap(item => str(item) ?? []) : [], code: str(meta.code), exitCode: num(meta.exitCode),
      durationMs: num(meta.durationMs), toolName: str(meta.toolName), preApproval: typeof meta.preApproval === "boolean" ? meta.preApproval : null, ...(meta.everywhere === true ? { everywhere: true as const } : {}) });
  }
  return runs;
}

const DECISION_WORDS: Readonly<Record<string, string>> = {
  deny: "refused", abstain: "let it go on", ask: "asked for a person's decision", "not-run": "did not run"
};
const CODE_WORDS: Readonly<Record<string, string>> = {
  HOOKS_UNTRUSTED: "the hooks file is not trusted on this machine, or a file it runs changed",
  HOOKS_INVALID: "the hooks file is not valid", INPUT_TOO_LARGE: "the call's arguments were too large for the hook"
};

/** Hook-run rows that could not be parsed (review L7): said, not silently dropped. */
function unreadableHookRows(events: readonly { readonly event_type: string; readonly meta_json: string | null }[]): number {
  return events.filter(row => {
    if (row.event_type !== "audit" || row.meta_json === null || !row.meta_json.includes(HOOK_RUN_AUDIT)) return false;
    try { const meta: unknown = JSON.parse(row.meta_json); return meta === null || typeof meta !== "object" || Array.isArray(meta); } catch { return true; }
  }).length;
}

/** One plain line per hook run, for `amc session show`, then how many hook rows could not be read. */
export function describeHookRuns(events: readonly { readonly event_type: string; readonly meta_json: string | null }[]): string[] {
  const unreadable = unreadableHookRows(events);
  const tail = unreadable === 0 ? [] : [`${unreadable} hook row${unreadable === 1 ? "" : "s"} could not be read, so this list may be incomplete.`];
  return [...projectHookRuns(events).map(run => {
    const what = `${run.event} hook${run.everywhere === true ? " of yours for all folders" : ""}${run.hook === null ? "" : ` ${run.hook.slice(run.event.length + 1)}`}${run.toolName === null ? "" : ` for ${run.toolName}`}`
      + `${run.preApproval === true ? " (before the approval question)" : ""}`;
    const why = run.code === null ? "" : ` (${CODE_WORDS[run.code] ?? run.code})`;
    const ignored = run.ignored.length === 0 ? "" : `; its "${run.ignored.join("\", \"")}" answer was ignored, because a hook cannot allow anything`;
    const timing = run.durationMs === null ? "" : `, ${run.durationMs} ms`;
    return `Hook: ${what} ${DECISION_WORDS[run.decision] ?? run.decision}${why}${ignored}${timing}.`;
  }), ...tail];
}
