/**
 * HP-35 review (H3, M1): the run settings that shape behaviour, each its own named part of the record, so a diff names
 * plan mode, the approval gate, stop limits, verify-on-stop, retries, delegation bounds, the shell decision or a tool
 * filter by name instead of hiding them in the prompt or composition digest. Values are the settings themselves
 * (flags, numbers, modes, short lists), never secrets; a long structured value is kept as its digest.
 */
import type { NativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { TURN_GUARD_DEFAULTS } from "../agent/turnGuards.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { RUN_SETTING_NAMES, type RunSettings } from "./harnessRecord.js";

type Setting = RunSettings[keyof RunSettings];

/** A setting as the record keeps it: flags and numbers as they are, structured values as canonical JSON (a digest past 512 characters). */
export function settingOf(value: unknown): Setting {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return value;
  if (Array.isArray(value) && value.every(item => typeof item === "string" && item.length <= 512) && value.length <= 256) return [...value].sort();
  const text = typeof value === "string" ? value : canonicalize(value);
  return text.length <= 512 ? text : `sha256:${sha256Hex(text)}`;
}

/** The settings a composed run knows about itself (a subset of ComposedTurnOptions); every field optional. */
export interface RunSettingInputs {
  readonly planMode?: { readonly withheldTools: readonly string[] };
  readonly approvalMode?: string;
  readonly approvalGate?: { readonly actionClass: string; readonly riskTier?: string; readonly toolNames?: readonly string[] | null;
    readonly gatesClasses?: Iterable<string>; readonly exemptToolNames?: Iterable<string> };
  readonly runLimits?: object;
  readonly verifyOnStop?: false;
  readonly validation?: { readonly configSha256: string; readonly checks: readonly { readonly id: string }[] };
  readonly route?: { readonly providerId: string };
  readonly routes?: readonly { readonly providerId: string; readonly retry?: object }[];
  readonly delegation?: { readonly maxDepth?: number; readonly maxActiveChildren?: number; readonly scope?: readonly string[];
    readonly stopConditions?: readonly string[]; readonly runner?: unknown };
  readonly parentShell?: NativeShellReadiness;
}

/** What the caller or the toolset adds: dispatch and tool modes, a skill's tool filter, the shell decision, a sub-agent's definition. */
export interface RunSettingExtras {
  readonly toolMode?: string;
  readonly tools?: string;
  readonly toolFilter?: readonly string[];
  readonly shell?: { readonly decision: string; readonly optInSource: string | null };
  readonly subagent?: { readonly name: string; readonly scope: string; readonly sha256: string };
}

function gateOf(gate: RunSettingInputs["approvalGate"]): unknown {
  if (gate === undefined) return undefined;
  return { actionClass: gate.actionClass, riskTier: gate.riskTier ?? null, toolNames: gate.toolNames ?? null,
    gatesClasses: gate.gatesClasses === undefined ? null : [...gate.gatesClasses].sort(),
    exemptToolNames: gate.exemptToolNames === undefined ? null : [...gate.exemptToolNames].sort() };
}

/** Every run setting by name; null where this surface does not set it. */
export function runSettingsOf(input: RunSettingInputs, extras: RunSettingExtras = {}): RunSettings {
  const retry = input.routes?.find(route => route.providerId === input.route?.providerId)?.retry;
  const d = input.delegation;
  const shell = extras.shell ?? (input.parentShell === undefined ? undefined : { decision: input.parentShell.decision, optInSource: input.parentShell.optInSource });
  const values: Record<(typeof RUN_SETTING_NAMES)[number], unknown> = {
    planMode: input.planMode !== undefined,
    approvalMode: input.approvalMode,
    approvalGate: gateOf(input.approvalGate),
    runLimits: input.runLimits,
    turnGuards: TURN_GUARD_DEFAULTS,
    verifyOnStop: input.verifyOnStop !== false,
    validation: input.validation === undefined ? undefined : { configSha256: input.validation.configSha256, checks: input.validation.checks.map(check => check.id) },
    retries: retry,
    delegation: d === undefined ? undefined : { maxDepth: d.maxDepth ?? null, maxActiveChildren: d.maxActiveChildren ?? null,
      scope: d.scope === undefined ? null : [...d.scope].sort(), stopConditions: d.stopConditions === undefined ? null : [...d.stopConditions], foreign: d.runner !== undefined },
    shell: shell === undefined ? undefined : `${shell.decision}${shell.optInSource === null ? "" : `:${shell.optInSource}`}`,
    toolMode: extras.toolMode, tools: extras.tools, toolFilter: extras.toolFilter,
    subagent: extras.subagent === undefined ? undefined : `${extras.subagent.name}@${extras.subagent.scope}:${extras.subagent.sha256}`
  };
  return Object.fromEntries(RUN_SETTING_NAMES.map(name => [name, settingOf(values[name])])) as RunSettings;
}
