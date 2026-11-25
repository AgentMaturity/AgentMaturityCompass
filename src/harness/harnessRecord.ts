/**
 * HP-35: the harness record. One small, versioned, canonical-JSON record that names every component shaping how one
 * agent behaves, and whose SHA-256 over the canonical bytes is the harness digest. Two runs with the same digest ran
 * the same harness; `diffHarnessRecords` names exactly which component moved.
 *
 * It references the digests AMC already keeps instead of hashing the same things again (composition digest, loop
 * digest, prompt and offered-tool digests from the composition provenance row, the Enforce resource manifest's
 * `resourcesSha256`, the signed tools config digest, the hook trust mark, skill tree digests, instruction file digests,
 * the sub-agent definitions digest, the compiled policy digests) and adds a value only where none existed. It decides
 * nothing: resume keeps the composition digest, lifecycle admission keeps `AgentVersionManifest`, A4 keeps its own.
 *
 * Only digests and identifiers: never a prompt, a hook command, a server's environment or a skill's text, and nothing
 * machine-specific (no absolute path, time, host name or random id) inside the hashed bytes. Context that helps a person
 * but would make the digest differ between machines (paths, the floor's sequence and signers) travels beside the record
 * in its evidence row, unhashed.
 *
 * Pure: no file or clock access here (src/harness/harnessWorkspace.ts reads the workspace).
 */
import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

const HARNESS_RECORD_SCHEMA = "amc.harness-record/v1";

const hex = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.string().min(1).max(512);
/** A component that could not be read is recorded as such (a fixed code, never an error text with a path). */
const unreadable = z.strictObject({ unreadable: z.string().regex(/^[a-z0-9-]{1,64}$/) });
const orUnreadable = <T extends z.ZodTypeAny>(schema: T) => z.union([schema, unreadable]);

const workspaceSchema = z.strictObject({
  amcVersion: id,
  /** Whether this machine trusts the folder (what loads follows from it); why is context, not identity (L0). */
  folderTrust: orUnreadable(z.strictObject({ trusted: z.boolean() })),
  instructionFiles: orUnreadable(z.array(z.strictObject({ path: id, sha256: hex, imports: z.array(z.strictObject({ path: id, sha256: hex })) }))),
  hooks: orUnreadable(z.strictObject({ active: z.boolean(), status: id, trustMark: hex.nullable() })),
  skills: orUnreadable(z.array(z.strictObject({ name: id, tier: id, scope: id, sha256: hex, treeSha256: hex.nullable() }))),
  toolsConfig: orUnreadable(z.strictObject({ sha256: hex.nullable(), signed: z.boolean() })),
  actionPolicy: orUnreadable(hex.nullable()),
  approvalPolicy: orUnreadable(hex.nullable()),
  budgets: orUnreadable(hex.nullable()),
  compiledPolicy: orUnreadable(z.strictObject({ policyDigest: id, planDigest: id }).nullable()),
  managedFloor: orUnreadable(z.strictObject({ state: id, policyId: id.nullable(), rulesSha256: hex.nullable() })),
  mcpServers: orUnreadable(z.array(z.strictObject({ scope: id, id, sha256: hex,
    pinState: z.enum(["pinned", "acknowledged-unpinned", "reviewed-before-pinning", "binary-pinned", "entry-file-pinned", "catalog-pinned"]).optional() }))),
  subagents: orUnreadable(hex),
  /** The Enforce resource manifest's digest, or the counts when the agent's folders pass the walk caps (M2). */
  agentResources: orUnreadable(z.union([hex, z.strictObject({ capped: z.strictObject({ files: z.number().int().nonnegative(), bytes: z.number().int().nonnegative() }) })])),
  sandbox: orUnreadable(id)
});
const route = z.strictObject({ providerId: id, model: id });
/** One run setting: a flag, a number, a mode or a short list, as the run used it; null when not set on this surface. */
const settingValue = z.union([z.boolean(), z.number(), z.string().max(512), z.array(z.string().max(512)).max(256)]).nullable();
export const RUN_SETTING_NAMES = ["planMode", "approvalMode", "approvalGate", "runLimits", "turnGuards", "verifyOnStop", "validation", "retries",
  "delegation", "shell", "toolMode", "tools", "toolFilter", "subagent"] as const;
type RunSettingName = typeof RUN_SETTING_NAMES[number];
const runSchema = z.strictObject({
  model: route,
  fallbackRoutes: z.array(route),
  /** Effort, thinking, max tokens: hashed with a domain tag and the route, never alone (L9). */
  providerParams: hex,
  loopSettings: id.nullable(),
  systemPrompt: hex,
  offeredTools: hex.nullable(),
  composition: id.nullable(),
  settings: z.strictObject(Object.fromEntries(RUN_SETTING_NAMES.map(name => [name, settingValue])) as Record<RunSettingName, typeof settingValue>)
});

/** Parses a record read from a file or an evidence row. Strict: an unknown key or a malformed value is refused. */
export const harnessRecordSchema = z.strictObject({
  schema: z.literal(HARNESS_RECORD_SCHEMA),
  agentId: id,
  workspace: workspaceSchema,
  /** Fixed when a session starts (model, prompt, tools offered, run settings); null in `amc harness show`. */
  run: runSchema.nullable()
});

export type HarnessRecord = z.infer<typeof harnessRecordSchema>;
export type WorkspaceHarness = HarnessRecord["workspace"];
export type RunHarness = NonNullable<HarnessRecord["run"]>;
export type RunSettings = RunHarness["settings"];

/** M5: one component checked on its own, so a bad value becomes that part's `invalid` code, never a blank record. */
export function checkWorkspacePart<K extends keyof WorkspaceHarness>(name: K, value: unknown): WorkspaceHarness[K] {
  const parsed = workspaceSchema.shape[name].safeParse(value);
  return (parsed.success ? parsed.data : { unreadable: "invalid" }) as WorkspaceHarness[K];
}

/** Sorted by UTF-16 code unit, so the bytes never depend on the locale. */
const byKey = <T>(key: (item: T) => string) => (a: T, b: T): number => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);

/** The record with every list in one order, so the same components always give the same bytes. */
export function buildHarnessRecord(input: { agentId: string; workspace: WorkspaceHarness; run: RunHarness | null }): HarnessRecord {
  const w = input.workspace;
  const list = <T>(value: T[] | { unreadable: string }, key: (item: T) => string): T[] | { unreadable: string } =>
    Array.isArray(value) ? [...value].sort(byKey(key)) : value;
  return harnessRecordSchema.parse({
    schema: HARNESS_RECORD_SCHEMA,
    agentId: input.agentId,
    workspace: { ...w,
      instructionFiles: list(w.instructionFiles, file => file.path),
      skills: list(w.skills, skill => `${skill.name}\0${skill.scope}`),
      mcpServers: list(w.mcpServers, server => `${server.scope}\0${server.id}`) },
    run: input.run
  });
}

/** SHA-256 over the canonical bytes of the whole record: the harness digest. */
export function harnessDigest(record: HarnessRecord): string {
  return sha256Hex(canonicalize(record));
}

/** SHA-256 over the workspace part alone: what `amc harness show` can know before a session starts. */
export function workspaceHarnessDigest(record: Pick<HarnessRecord, "agentId" | "workspace">): string {
  return sha256Hex(canonicalize({ schema: HARNESS_RECORD_SCHEMA, agentId: record.agentId, workspace: record.workspace }));
}

export interface HarnessDiff {
  readonly same: boolean;
  /** Every part whose value differs, by name (a run setting by its own name); nothing is inferred or hidden (H3). */
  readonly changed: readonly string[];
  /** Run parts present on one side only (a record from `amc harness show` has none). */
  readonly notCompared: readonly string[];
}

const differ = (a: unknown, b: unknown): boolean => canonicalize(a) !== canonicalize(b);

/** Which parts differ between two records, by name only (never a value). */
export function diffHarnessRecords(a: HarnessRecord, b: HarnessRecord): HarnessDiff {
  const changed: string[] = a.agentId === b.agentId ? [] : ["agentId"];
  for (const key of Object.keys(a.workspace) as (keyof WorkspaceHarness)[]) if (differ(a.workspace[key], b.workspace[key])) changed.push(key);
  const runKeys = Object.keys(runSchema.shape).filter(key => key !== "settings") as Exclude<keyof RunHarness, "settings">[];
  const notCompared = a.run === null || b.run === null ? (a.run === b.run ? [] : [...runKeys, ...RUN_SETTING_NAMES]) : [];
  if (a.run !== null && b.run !== null) {
    for (const key of runKeys) if (differ(a.run[key], b.run[key])) changed.push(key);
    for (const name of RUN_SETTING_NAMES) if (differ(a.run.settings[name], b.run.settings[name])) changed.push(name);
  }
  return { same: changed.length === 0 && notCompared.length === 0, changed, notCompared };
}
