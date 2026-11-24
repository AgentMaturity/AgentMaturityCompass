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

export const HARNESS_RECORD_SCHEMA = "amc.harness-record/v1";

const hex = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.string().min(1).max(512);
/** A component that could not be read is recorded as such (a fixed code, never an error text with a path). */
const unreadable = z.strictObject({ unreadable: z.string().regex(/^[a-z0-9-]{1,64}$/) });
const orUnreadable = <T extends z.ZodTypeAny>(schema: T) => z.union([schema, unreadable]);

const workspaceSchema = z.strictObject({
  amcVersion: id,
  folderTrust: orUnreadable(z.strictObject({ trusted: z.boolean(), reason: id })),
  instructionFiles: orUnreadable(z.array(z.strictObject({ path: id, sha256: hex, imports: z.array(z.strictObject({ path: id, sha256: hex })) }))),
  hooks: orUnreadable(z.strictObject({ active: z.boolean(), status: id, trustMark: hex.nullable() })),
  skills: orUnreadable(z.array(z.strictObject({ name: id, tier: id, scope: id, sha256: hex, treeSha256: hex.nullable() }))),
  toolsConfig: orUnreadable(z.strictObject({ sha256: hex.nullable(), signed: z.boolean() })),
  actionPolicy: orUnreadable(hex.nullable()),
  approvalPolicy: orUnreadable(hex.nullable()),
  budgets: orUnreadable(hex.nullable()),
  compiledPolicy: orUnreadable(z.strictObject({ policyDigest: id, planDigest: id }).nullable()),
  managedFloor: orUnreadable(z.strictObject({ state: id, policyId: id.nullable(), rulesSha256: hex.nullable() })),
  mcpServers: orUnreadable(z.array(z.strictObject({ scope: id, id, sha256: hex }))),
  subagents: orUnreadable(hex),
  agentResources: orUnreadable(hex),
  sandbox: orUnreadable(id)
});
const route = z.strictObject({ providerId: id, model: id });
const runSchema = z.strictObject({
  model: route,
  fallbackRoutes: z.array(route),
  providerParams: hex,
  loopSettings: id.nullable(),
  systemPrompt: hex,
  offeredTools: hex.nullable(),
  composition: id.nullable()
});

/** Parses a record read from a file or an evidence row. Strict: an unknown key or a malformed value is refused. */
export const harnessRecordSchema = z.strictObject({
  schema: z.literal(HARNESS_RECORD_SCHEMA),
  agentId: id,
  workspace: workspaceSchema,
  /** Fixed when a session starts (model, prompt, tools offered, loop settings); null in `amc harness show`. */
  run: runSchema.nullable()
});

export type HarnessRecord = z.infer<typeof harnessRecordSchema>;
export type WorkspaceHarness = HarnessRecord["workspace"];
export type RunHarness = NonNullable<HarnessRecord["run"]>;
type ComponentName = keyof WorkspaceHarness | keyof RunHarness;

/**
 * Aggregates: digests other AMC records already keep that cover several components at once. A diff names one only when
 * none of the components that feed it moved; otherwise it is listed as moved because of them.
 */
const AGGREGATE_FEEDERS: Readonly<Partial<Record<ComponentName, readonly ComponentName[]>>> = {
  systemPrompt: ["amcVersion", "agentResources"],
  offeredTools: ["amcVersion", "toolsConfig", "mcpServers", "subagents", "skills", "sandbox", "compiledPolicy", "managedFloor"],
  composition: ["amcVersion", "model", "fallbackRoutes", "systemPrompt"]
};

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
  /** Components whose value differs, by name; an aggregate only when nothing that feeds it moved. */
  readonly changed: readonly string[];
  /** Aggregates that moved because a component that feeds them changed. */
  readonly movedWith: readonly string[];
  /** Run components present on one side only (a record from `amc harness show` has none). */
  readonly notCompared: readonly string[];
}

/** Which components differ between two records, by name only (never a value). */
export function diffHarnessRecords(a: HarnessRecord, b: HarnessRecord): HarnessDiff {
  const differs = new Set<ComponentName>();
  for (const key of Object.keys(a.workspace) as (keyof WorkspaceHarness)[]) {
    if (canonicalize(a.workspace[key]) !== canonicalize(b.workspace[key])) differs.add(key);
  }
  const runKeys = Object.keys(runSchema.shape) as (keyof RunHarness)[];
  const notCompared = a.run === null || b.run === null ? (a.run === b.run ? [] : runKeys) : [];
  if (a.run !== null && b.run !== null) {
    for (const key of runKeys) if (canonicalize(a.run[key]) !== canonicalize(b.run[key])) differs.add(key);
  }
  const movedWith = [...differs].filter(name => AGGREGATE_FEEDERS[name]?.some(feeder => differs.has(feeder)) === true);
  const changed = [...(a.agentId === b.agentId ? [] : ["agentId"]), ...[...differs].filter(name => !movedWith.includes(name))];
  return { same: changed.length === 0 && movedWith.length === 0 && notCompared.length === 0, changed, movedWith, notCompared };
}
