/**
 * The settings that count for everybody in this workspace (docs/SETTINGS.md). They stand in its signed files, and this file
 * holds what is the same for each of them: only an owner changes them, after reading what is in force. A value that makes AMC
 * weaker needs a second yes. A signed note says who changed what. Each file has its keeper in src/settings/kept.
 *
 * They are no part of the personal register (src/settings/register.ts), so nobody's own file and no value that an
 * organisation gives to people can stand in for one.
 */
import { ZodError } from "zod";
import { getMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { agentMarker } from "../vault/operatorContext.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { aisKeeper } from "./kept/ais.js";
import type { Keeper, KeptFile, KeptSetting, KeptValues } from "./kept/keeper.js";
import { firewallKeeper } from "./kept/firewall.js";
import { opsKeeper } from "./kept/ops.js";
import { assertFits, SettingsError } from "./settingsStore.js";
import type { SettingsSet } from "./profiles.js";
import { assertStartSettings, startSet, START_SETTINGS } from "./startSettings.js";
import { inWords, TAKES_EFFECT, type SettingValue } from "./settingTypes.js";

/** Every signed file whose settings AMC shows. */
export const KEEPERS: readonly Keeper[] = [opsKeeper, firewallKeeper, aisKeeper];
const SETTINGS_CHANGED = "SETTINGS_CHANGED", SETTINGS_NOT_CHANGED = "SETTINGS_NOT_CHANGED";

export interface KeptSettingView extends Omit<KeptSetting, "takesEffect"> {
  readonly id: string;
  readonly value: SettingValue | null;
  readonly from: "default" | "workspace";
  readonly takesEffect: string;
  readonly file: string;
}
export interface KeptView {
  readonly settings: readonly KeptSettingView[];
  /** What an owner suggests to everybody here, as a set. Null: nothing. */
  readonly start: SettingsSet | null;
  readonly files: readonly {
    readonly file: string;
    /** Goes back with a change, so that AMC knows what the owner looked at. Null while nothing here can be changed. */
    readonly seen: string | null;
    readonly problem: string | null;
  }[];
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const keeperOf = (id: string): Keeper | undefined => KEEPERS.find(({ settings }) => Object.hasOwn(settings, id));
export const keptSetting = (id: string): KeptSetting | undefined => keeperOf(id)?.settings[id];

/** The file in force, or why nothing in it can be changed. */
function opened({ file, make, open, refusal }: Keeper, workspace: string): KeptFile | SettingsError {
  try {
    return open(workspace) ?? new SettingsError("NO_FILE", 409, `There is no ${file} here yet, so AMC works with what it came with. An owner makes it with: ${make}`);
  } catch (error) {
    return new SettingsError("NOT_CHECKED", 409, refusal(error) ?? `AMC cannot check the signature of ${file}, so it changes nothing there. Run amc verify all to see what is wrong.`, { cause: error });
  }
}

export function keptView(workspace: string): KeptView {
  const files = KEEPERS.map(keeper => ({ keeper, now: opened(keeper, workspace) }));
  const suggested = files.find(({ keeper }) => Object.hasOwn(keeper.settings, START_SETTINGS))?.now;
  return {
    settings: files.flatMap(({ keeper: { file, settings }, now }) => Object.entries(settings).map(([id, setting]) => {
      const start = setting.control.default, value = now instanceof SettingsError ? start : now.values[id] ?? null;
      return { id, ...setting, value, from: same(value, start) ? "default" as const : "workspace" as const, takesEffect: TAKES_EFFECT[setting.takesEffect], file };
    })),
    start: suggested === undefined || suggested instanceof SettingsError ? null : startSet(suggested.values[START_SETTINGS]),
    files: files.map(({ keeper: { file }, now }) => now instanceof SettingsError ? { file, seen: null, problem: now.message } : { file, seen: now.digest, problem: null })
  };
}

const inForce = (keeper: Keeper, workspace: string): KeptFile | null => { const now = opened(keeper, workspace); return now instanceof SettingsError ? null : now; };
/** The settings with a value that makes AMC less strict than it came. */
export const looserSettings = (workspace: string): ReadonlySet<string> => new Set(KEEPERS.flatMap(keeper => inForce(keeper, workspace)?.looser() ?? []));
/** The digest of each signed file and when it got its signature. A file that is not there or does not verify is left out. */
export const signedFiles = (workspace: string): ReadonlyMap<string, Pick<KeptFile, "digest" | "signedAt">> =>
  new Map(KEEPERS.flatMap(keeper => { const now = inForce(keeper, workspace); return now === null ? [] : [[keeper.file, now] as const]; }));

export interface KeptChange {
  readonly workspace: string;
  /** The account of the owner who signed in, or null at the terminal, where the key store says who may sign. */
  readonly ownerId: string | null;
  readonly checkOwner: () => void;
  readonly values: KeptValues;
  /** The digest of the file that the owner looked at. */
  readonly seen: string | null;
  /** The owner has read what gets weaker. */
  readonly confirmed?: boolean;
}

/** The one file that these settings stand in. */
function oneKeeper(ids: readonly string[]): Keeper {
  const unknown = ids.find(id => keeperOf(id) === undefined);
  if (unknown !== undefined) throw new SettingsError("SETTING_UNKNOWN", 404, `This workspace has no setting ${unknown}.`);
  const [first, ...more] = new Set(ids.map(id => keeperOf(id)!));
  if (first === undefined || more.length > 0) throw new SettingsError("INPUT_INVALID", 400, "Change the settings of one file at a time.");
  return first;
}

function refusalOf(keeper: Keeper, error: unknown): SettingsError {
  if (error instanceof SettingsError) return error;
  if (isVaultLockedError(error)) return new SettingsError("VAULT_LOCKED", 423, "The key store of AMC is locked, so AMC cannot sign the change. Unlock it, then try again.", { cause: error });
  if (error instanceof ZodError) return new SettingsError("VALUE_REFUSED", 400, `${keeper.file} does not take this value. Nothing changed.`, { cause: error });
  return new SettingsError("NOT_SAVED", 409, `${keeper.refusal(error) ?? "AMC could not save this."} Nothing changed.`, { cause: error });
}

/** Changes signed settings, or says in words why not. Null puts one back to what AMC came with. */
export async function changeKept({ workspace, ownerId, checkOwner, values, seen, confirmed = false }: KeptChange): Promise<void> {
  if (agentMarker() !== null || getMode(workspace) === "agent") {
    throw new SettingsError("AGENT_PROCESS", 403, "An AI started this AMC, so AMC does not change the settings of the workspace. Start AMC yourself and try again.");
  }
  if (process.env.AMC_NO_SIGN === "1") throw new SettingsError("NO_SIGNING", 409, "AMC runs without signing here, so it changes no setting of the workspace.");
  const keeper = oneKeeper(Object.keys(values)), { file, settings } = keeper;
  for (const [id, value] of Object.entries(values)) {
    assertFits(settings[id]!, value);
    if (id === START_SETTINGS) assertStartSettings(value);
  }
  const now = opened(keeper, workspace);
  if (now instanceof SettingsError) throw now;
  if (now.digest !== seen) throw new SettingsError("SETTINGS_CHANGED", 409, "Somebody changed these settings while you read them. Look at them again.");
  const wanted = Object.entries(values).map(([id, value]) => [id, value ?? settings[id]!.control.default] as const);
  const changes: KeptValues = Object.fromEntries(wanted.filter(([id, value]) => !same(value, now.values[id])));
  if (Object.keys(changes).length === 0) return;

  let noted = false;
  try {
    const weaker = now.weaker(changes);
    if (weaker.length > 0 && !confirmed) {
      const each = weaker.map(id => `${settings[id]!.title}: from ${inWords(settings[id]!.control, now.values[id]!)} to ${inWords(settings[id]!.control, changes[id]!)}.`);
      throw new SettingsError("WEAKER_NEEDS_YES", 409, `This makes AMC less strict. ${each.join(" ")}`);
    }
    const payload = { ownerUserId: ownerId, through: ownerId === null ? "terminal" : "browser", file, previousDigest: now.digest,
      previousSignedAt: now.signedAt, digest: now.after(changes),
      changes: Object.entries(changes).map(([id, to]) => ({ id, from: now.values[id], to, weaker: weaker.includes(id) })) };
    await now.sign(changes, { checkOwner, note: () => {
      appendOpsAuditEvent({ workspace, auditType: SETTINGS_CHANGED, severity: weaker.length > 0 ? "HIGH" : "MEDIUM", payload });
      noted = true;
    } });
  } catch (error) {
    // The note says that the file changes now. When the file could not change after all, a second note says so.
    if (noted) appendOpsAuditEvent({ workspace, auditType: SETTINGS_NOT_CHANGED, severity: "HIGH", payload: { file, previousDigest: now.digest, ids: Object.keys(changes) } });
    throw refusalOf(keeper, error);
  }
}
