import type { Command } from "commander";
import { loadRunnableCommandHooks } from "./extensions/nativeCommandHookGate.js";
import { agentMarker } from "./vault/operatorContext.js";
import { getMode } from "./mode/mode.js";
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES } from "./agent/nativeToolCapabilities.js";
import {
  commandHookMatches, loadNativeCommandHooks, NATIVE_COMMAND_HOOK_DENY_EVENTS, NATIVE_COMMAND_HOOK_EMITTED, NATIVE_COMMAND_HOOK_EVENTS,
  NativeCommandHookError, staleCommandHookReferences, trustNativeCommandHooks, untrustNativeCommandHooks, type NativeCommandHookEvent
} from "./extensions/nativeCommandHookConfig.js";
import { nativeCommandHookInput, runNativeCommandHook } from "./extensions/nativeCommandHooks.js";
import { HOOK_CASES_NOTE, HookCasesInvalid, readHookCases, runHookCases } from "./extensions/nativeCommandHookCases.js";
import { oneLineText } from "./utils/terminalEscape.js";

/**
 * `amc native-extension hooks inspect | trust | untrust | test` (SH-EXT-01). Inspect never runs anything and shows the
 * parsed handlers, every bound file with its digest and the trust value for an UNTRUSTED file too, so the review
 * happens before acceptance; trust records this machine's acceptance of exactly that value; untrust retires it; test
 * runs the matching handlers of a trusted file with a synthetic input and prints what the loop would have done; with
 * --cases it runs a file of expected outcomes through the loop's decision path and exits 1 on a mismatch (HL-15).
 */

const BUILTIN_NAMES = [...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES].map(capability => capability.name);

function fail(error: unknown, json: boolean): void {
  const code = error instanceof NativeCommandHookError ? error.code : "HOOKS_OPERATION_FAILED";
  const message = error instanceof Error ? error.message : "The hooks operation failed.";
  if (json) console.log(JSON.stringify({ ok: false, code, message }, null, 2)); else console.error(message);
  process.exitCode = 1;
}

const PERMISSION_NO_GATE_NOTE = "PermissionRequest: in a run with no approval gate (no --approval-mode or --approve-tools), a refusal is still honoured and an ask is refused, because nobody can be asked; the same holds for an ask in a run with no terminal.";
function inspection(workspace: string) {
  const load = loadNativeCommandHooks(workspace);
  const handlers = load.status === "trusted" || load.status === "untrusted" ? load.handlers.map(handler => ({
    event: handler.event, index: handler.index, matcher: handler.matcher || "*", argv: handler.argv, timeoutMs: handler.timeoutMs,
    acceptTruncatedInput: handler.acceptTruncatedInput, emitted: NATIVE_COMMAND_HOOK_EMITTED.includes(handler.event),
    denyCapable: NATIVE_COMMAND_HOOK_DENY_EVENTS.includes(handler.event),
    // Built-in names only: MCP tools are mcp_<server>_<hash> and exist per mount, so a matcher for one is checked at run time.
    matchesBuiltinTools: handler.event === "PreToolUse" || handler.event === "PostToolUse" || handler.event === "PermissionRequest"
      ? BUILTIN_NAMES.filter(name => commandHookMatches(handler.matcher, name)) : null,
    // HL-05: the handler's notes, as one escaped line each; absent when it has none.
    ...(handler.controlNote === undefined ? {} : { controlNote: Object.fromEntries(Object.entries(handler.controlNote)
      .filter(([, value]) => value !== undefined).map(([key, value]) => [key, oneLineText(value, 500)])) })
  })) : [];
  // Review M3: say what a PermissionRequest hook does in a run that composes no approval gate.
  const notes = handlers.some(handler => handler.event === "PermissionRequest") ? [PERMISSION_NO_GATE_NOTE] : [];
  return { ok: true, ...load, handlers, notes, authority: "Hooks observe, or deny PreToolUse, UserPromptSubmit and PermissionRequest; a PermissionRequest hook may also ask for a person's decision. They never allow, rewrite arguments, add context or bypass an approval (D55)." };
}

/** The trusted hooks file for a command that runs handlers: the gated loader, so an untrusted folder or a floor switch runs nothing. */
function runnableHooks(workspace: string) {
  const load = loadRunnableCommandHooks(workspace);
  if (load.status === "absent" && loadNativeCommandHooks(workspace).status !== "absent") {
    throw new NativeCommandHookError("HOOKS_NOT_RUN", "This folder's hooks do not run: either this machine has not trusted the folder (amc trust workspace), or your organisation's settings turn folder hooks off (amc managed show).");
  }
  if (load.status !== "trusted") throw new NativeCommandHookError(load.status === "absent" ? "HOOKS_ABSENT" : "HOOKS_UNTRUSTED", load.status === "absent" ? `${load.path} does not exist.` : load.reason);
  return load;
}

/** HL-15: exit 2 for an invalid file (nothing runs), 1 when a case fails or reached no hook, 0 when all pass. */
async function testCases(file: string, json: boolean): Promise<void> {
  let cases;
  try { cases = readHookCases(file); } catch (error) {
    if (!(error instanceof HookCasesInvalid)) throw error;
    if (json) console.log(JSON.stringify({ ok: false, status: "invalid", code: "HOOK_CASES_INVALID", message: error.message }, null, 2)); else console.error(error.message);
    process.exitCode = 2;
    return;
  }
  const results = await runHookCases(process.cwd(), runnableHooks(process.cwd()), cases);
  const passed = results.every(result => result.status === "passed");
  process.exitCode = passed ? 0 : 1;
  if (json) { console.log(JSON.stringify({ ok: passed, status: passed ? "passed" : "failed", cases: results, note: HOOK_CASES_NOTE }, null, 2)); return; }
  for (const result of results) {
    const exit = result.actual?.exitCode === undefined ? "" : ` exit=${result.actual.terminatedBy ?? result.actual.exitCode ?? "none"}`;
    const actual = result.actual === undefined ? "" : `: ${result.actual.decision}${result.actual.reason === undefined ? "" : ` (${result.actual.reason})`}${exit}`;
    console.log(`${result.status === "passed" ? "PASS" : "FAIL"} ${result.id} ${result.event}${actual}${result.mismatches.length === 0 ? "" : ` [${result.mismatches.join(", ")}]`}`);
  }
  console.log(`${results.filter(result => result.status === "passed").length} of ${results.length} cases passed. ${HOOK_CASES_NOTE}`);
}

export function registerNativeHookCommands(extension: Command): void {
  const hooks = extension.command("hooks").description("Operator command hooks in .amc/hooks.json: inspect, trust this machine to run them, test one event");
  hooks.command("inspect")
    .description("Show the workspace hooks file, its digest, trust state and resolved handlers without running anything")
    .option("--json", "machine-readable output")
    .action((opts: { json?: boolean }) => {
      try {
        const view = inspection(process.cwd());
        if (opts.json) { console.log(JSON.stringify(view, null, 2)); return; }
        console.log(`Hooks file: ${view.path}\nStatus: ${view.status}${"sha256" in view && view.sha256 ? `\nsha256: ${view.sha256}` : ""}${"reason" in view ? `\n${view.reason}` : ""}`);
        for (const reference of "references" in view ? view.references : []) console.log(`bound workspace file: ${reference.rel} sha256=${reference.sha256}`);
        if ("mark" in view) console.log(`trust value (--sha256): ${view.mark}`);
        for (const handler of view.handlers) {
          const warn = handler.denyCapable && handler.matchesBuiltinTools !== null && handler.matchesBuiltinTools.length === 0 ? " (matches no built-in tool; only an MCP tool of that name would be guarded)" : "";
          console.log(`${handler.event} #${handler.index} matcher=${handler.matcher} ${handler.emitted ? "" : "[not emitted by this build] "}timeout=${handler.timeoutMs}ms: ${handler.argv.join(" ")}${warn}`);
          for (const [key, value] of Object.entries(handler.controlNote ?? {})) console.log(`  ${key}: ${value}`);
        }
        for (const note of view.notes) console.log(note);
        console.log(view.authority);
      } catch (error) { fail(error, opts.json === true); }
    });
  hooks.command("trust")
    .description("Accept the workspace hooks file's trust value (its digest bound to every file under .amc/hooks/) on this machine; required again after any change")
    .requiredOption("--sha256 <value>", "the trust value printed by hooks inspect, after you reviewed the file and its bound files")
    .option("--json", "machine-readable output")
    .action((opts: { sha256: string; json?: boolean }) => {
      try {
        // A tool call or an agent's process never accepts hooks, as with folder consent (recordFolderConsent).
        if (agentMarker(process.env) !== null || getMode(process.cwd()) === "agent") throw new NativeCommandHookError("HOOKS_TRUST_REFUSED", "Trusting a hooks file needs a person at their own terminal; an AI agent's process cannot do it. Nothing was changed.");
        const result = trustNativeCommandHooks(process.cwd(), opts.sha256);
        if (opts.json) console.log(JSON.stringify({ ok: true, ...result }, null, 2));
        else console.log(`Trusted ${result.path} (sha256 ${result.sha256}, ${result.handlers} handlers${result.references.length === 0 ? "" : `, bound to ${result.references.map(reference => reference.rel).join(", ")}`}) on this machine.`);
      } catch (error) { fail(error, opts.json === true); }
    });
  hooks.command("untrust")
    .description("Retire this machine's acceptance of the workspace hooks file; a present file is untrusted again and a missing one no longer fails closed")
    .option("--json", "machine-readable output")
    .action((opts: { json?: boolean }) => {
      try {
        const result = untrustNativeCommandHooks(process.cwd());
        if (opts.json) console.log(JSON.stringify({ ok: true, ...result }, null, 2));
        else console.log(result.retired ? `Retired this machine's acceptance of ${result.path}.` : `This machine had not accepted ${result.path}; nothing to retire.`);
      } catch (error) { fail(error, opts.json === true); }
    });
  hooks.command("test [event]")
    .description(`Run the trusted handlers for one event with a synthetic input, or check a file of cases: ${NATIVE_COMMAND_HOOK_EVENTS.join(", ")}`)
    .option("--tool <name>", "tool name for PreToolUse/PostToolUse/PermissionRequest matchers (default fs.write)")
    .option("--cases <file>", "JSON file of cases with the expected decision (deny, allow, ask, observed); exits 1 on a mismatch or a case no hook reached, 2 on an invalid file")
    .option("--json", "machine-readable output")
    .action(async (eventInput: string | undefined, opts: { tool?: string; cases?: string; json?: boolean }) => {
      try {
        if (opts.cases !== undefined) {
          if (eventInput !== undefined || opts.tool !== undefined) throw new NativeCommandHookError("HOOK_CASES_FLAGS", "With --cases, each case names its own event and tool; leave out <event> and --tool.");
          await testCases(opts.cases, opts.json === true);
          return;
        }
        const event = NATIVE_COMMAND_HOOK_EVENTS.find(candidate => candidate === eventInput) as NativeCommandHookEvent | undefined;
        if (event === undefined) throw new NativeCommandHookError("EVENT_UNKNOWN", `${eventInput === undefined ? "Name a hook event or pass --cases <file>" : `Unknown hook event ${JSON.stringify(eventInput)}`}; one of ${NATIVE_COMMAND_HOOK_EVENTS.join(", ")}.`);
        const load = runnableHooks(process.cwd());
        const tool = opts.tool ?? "fs.write";
        const input = nativeCommandHookInput(event, { sessionId: null, cwd: process.cwd() }, event === "PreToolUse" || event === "PermissionRequest"
          ? { tool_name: tool, tool_use_id: "hooks-test", action_class: "WRITE_LOW", requested_mode: "SIMULATE", tool_input: { path: "hooks-test.txt", content: "" }, tool_input_truncated: false,
            ...(event === "PermissionRequest" ? { would_ask: true } : {}), synthetic: true }
          : event === "PostToolUse" ? { tool_name: tool, tool_use_id: "hooks-test", tool_response: { ok: true, output_sha256: "0".repeat(64), output_bytes: 0 }, synthetic: true }
          : event === "UserPromptSubmit" ? { prompt: "hooks test", prompt_truncated: false, synthetic: true } : { synthetic: true });
        const byTool = event === "PreToolUse" || event === "PostToolUse" || event === "PermissionRequest";
        const matching = load.handlers.filter(handler => handler.event === event && (!byTool || commandHookMatches(handler.matcher, tool)));
        const runs = [];
        for (const handler of matching) {
          const stale = staleCommandHookReferences(process.cwd(), load); // before every spawn, as the loop does
          if (stale !== undefined) throw new NativeCommandHookError("HOOKS_UNTRUSTED", stale);
          const run = await runNativeCommandHook(handler, input, process.cwd(), load.references);
          runs.push({ index: handler.index, matcher: handler.matcher || "*", argv: handler.argv, decision: run.decision, ...(run.reason === undefined ? {} : { reason: run.reason }), exitCode: run.exitCode, terminatedBy: run.terminatedBy, stderr: run.stderr });
        }
        const denied = NATIVE_COMMAND_HOOK_DENY_EVENTS.includes(event) ? runs.find(run => run.decision === "deny") : undefined;
        const result = { ok: true, event, tool, emitted: NATIVE_COMMAND_HOOK_EMITTED.includes(event), denyCapable: NATIVE_COMMAND_HOOK_DENY_EVENTS.includes(event),
          outcome: denied ? "deny" : runs.some(run => run.decision === "ask") ? "ask (a person is asked before the call runs)"
            : NATIVE_COMMAND_HOOK_DENY_EVENTS.includes(event) ? "allowed-to-proceed (no hook denied; the loop's own guards still apply)" : "observed", runs };
        if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
        console.log(`${event} (${tool}): ${result.outcome}${result.emitted ? "" : " [event not emitted by this build]"}`);
        for (const run of runs) console.log(`#${run.index} ${run.argv.join(" ")}: ${run.decision}${run.reason === undefined ? "" : ` (${run.reason})`} exit=${run.exitCode ?? run.terminatedBy ?? "none"}${run.stderr ? ` stderr: ${run.stderr}` : ""}`);
        if (runs.length === 0) console.log("No handler matched.");
      } catch (error) { fail(error, opts.json === true); }
    });
}
