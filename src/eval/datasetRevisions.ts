import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { readContained } from "../utils/containedFs.js";
import { canonicalize } from "../utils/json.js";

export interface DatasetCase {
  id: string; prompt: string; expected?: string | null; notExpected?: string | null;
  assertion?: string; tags?: string[]; weight?: number; addedAt?: string; splits?: string[];
  source?: { id: string; datasetId?: string; versionId?: string; spanId?: string; format: string };
  [key: string]: unknown;
}
export interface Dataset {
  name: string; id: string; category: string; description: string; createdAt: string; updatedAt: string;
  version: number; cases: DatasetCase[];
  [key: string]: unknown;
}
type Origin = "legacy" | "create" | "append" | "replace" | "remove" | "rollback" | "import";
interface Manifest {
  schema: "amc.dataset.revision.v1"; parent: string | null; origin: Origin; contentDigest: string;
  sourceDigest?: string; examplesDigest: string;
}
export interface DatasetRevision extends Manifest { revision: string; dataset: Dataset }
export interface EditOptions { expectedHead?: string; sourceDigest?: string; dryRun?: boolean; beforePublish?: () => void; replay?: (dataset: Dataset) => boolean; committedReplay?: (previous: DatasetRevision) => DatasetRevision | null }
const hash = (value: unknown) => sha256Hex(canonicalize(value));

function checkedPath(path: string): string {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Use a dataset path without symlinks.");
  return path;
}
export function datasetDirectory(workspace: string): string {
  return checkedPath(join(checkedPath(join(workspace, ".amc")), "datasets"));
}
export function datasetFile(workspace: string, name: string): string {
  if (!name.trim() || name === "." || name === ".." || /[\\/:\x00-\x1F]/u.test(name)) throw new Error("Use a single filename for the dataset name.");
  return checkedPath(join(datasetDirectory(workspace), name + ".json"));
}
function objectPath(path: string, revision: string): string {
  if (!/^[a-f0-9]{64}$/.test(revision)) throw new Error("Invalid dataset revision digest.");
  const root = checkedPath(join(dirname(path), ".revisions"));
  return checkedPath(join(checkedPath(join(root, sha256Hex(path.slice(dirname(path).length + 1)))), revision + ".json"));
}

function makeRevision(dataset: Dataset, parent: string | null, origin: Origin, sourceDigest?: string): DatasetRevision {
  const manifest: Manifest = { schema: "amc.dataset.revision.v1", parent, origin, contentDigest: hash(dataset), examplesDigest: hash(dataset.cases), ...(sourceDigest ? { sourceDigest } : {}) };
  return { ...manifest, revision: hash(manifest), dataset };
}

function validateCases(cases: DatasetCase[]): void {
  if (!Array.isArray(cases)) throw new Error("Invalid dataset cases.");
  const ids = new Set<string>();
  for (const row of cases) {
    if (!row || typeof row.id !== "string" || !row.id.trim() || ids.has(row.id)) throw new Error("Missing or duplicate dataset example ID.");
    if (typeof row.prompt !== "string") throw new Error("Dataset example requires a text prompt.");
    ids.add(row.id);
  }
}

type ReadDatasetBytes = (path: string) => Buffer;
function readObject(path: string, digest: string, read: ReadDatasetBytes = readFileSync): DatasetRevision {
  const saved = JSON.parse(read(objectPath(path, digest)).toString("utf8")) as DatasetRevision;
  const { dataset, revision, ...manifest } = saved;
  if (revision !== digest || manifest.schema !== "amc.dataset.revision.v1" || hash(manifest) !== digest || hash(dataset) !== manifest.contentDigest || hash(dataset.cases) !== manifest.examplesDigest) {
    throw new Error("Dataset revision digest mismatch.");
  }
  validateCases(dataset.cases);
  if (manifest.origin === "legacy") {
    const bytes = read(checkedPath(objectPath(path, digest) + ".legacy"));
    if (sha256Hex(bytes) !== manifest.sourceDigest) throw new Error("Legacy dataset source digest mismatch.");
  }
  return saved;
}

function current(path: string, name: string, read: ReadDatasetBytes = readFileSync): DatasetRevision {
  if (!existsSync(path)) throw new Error(`Dataset "${name}" not found.`);
  const bytes = read(path);
  const { datasetRevision, ...data } = JSON.parse(bytes.toString("utf8"));
  if (data.name !== name || !Array.isArray(data.cases)) throw new Error("Invalid dataset identity or cases.");
  if (datasetRevision !== undefined) {
    const saved = readObject(path, datasetRevision, read);
    if (hash(data) !== saved.contentDigest) throw new Error("Current dataset differs from its revision.");
    return saved;
  }
  const sourceDigest = sha256Hex(bytes);
  data.id ??= hash(["legacy-dataset", name, sourceDigest]);
  data.category ??= "custom";
  data.description ??= "";
  data.version ??= 1;
  data.updatedAt ??= data.createdAt ?? "1970-01-01T00:00:00.000Z";
  data.createdAt ??= data.updatedAt;
  data.cases = data.cases.map((row: DatasetCase, ordinal: number) => ({
    ...row, id: row.id ?? hash([name, sourceDigest, ordinal]),
  }));
  validateCases(data.cases);
  return makeRevision(data as Dataset, null, "legacy", sourceDigest);
}

export function readDatasetRevision(workspace: string, name: string, revision?: string,
  limits?: { maxFiles: number; maxBytes: number }): DatasetRevision {
  const path = datasetFile(workspace, name);
  let files = 0, bytes = 0;
  const read: ReadDatasetBytes = limits ? (file) => {
    if (++files > limits.maxFiles || bytes >= limits.maxBytes) throw new Error("Dataset revision exceeds the bounded read.");
    const data = readContained(workspace, relative(workspace, file), limits.maxBytes - bytes);
    bytes += data.length;
    return data;
  } : readFileSync;
  let selected = current(path, name, read);
  if (!revision) return selected;
  while (selected.revision !== revision && selected.parent) selected = readObject(path, selected.parent, read);
  if (selected.revision !== revision) throw new Error("Dataset revision was not published in this dataset.");
  return selected;
}

export function datasetHistory(workspace: string, name: string): Omit<DatasetRevision, "dataset">[] {
  const path = datasetFile(workspace, name);
  let selected = current(path, name);
  const history: Omit<DatasetRevision, "dataset">[] = [];
  for (;;) {
    const { dataset, ...metadata } = selected;
    history.push(metadata);
    if (!selected.parent) return history;
    selected = readObject(path, selected.parent);
  }
}

function saveObject(path: string, revision: DatasetRevision): void {
  const file = objectPath(path, revision.revision);
  if (existsSync(file)) readObject(path, revision.revision);
  else writeFileAtomic(file, canonicalize(revision), 0o600);
}

export function editDataset(workspace: string, name: string, mode: "new" | "existing" | "append", origin: Origin,
  update: (dataset: Dataset) => void, options: EditOptions = {}): DatasetRevision {
  const path = datasetFile(workspace, name);
  const operation = () => {
    const previous = existsSync(path) ? current(path, name) : undefined;
    if (mode === "existing" && !previous) throw new Error(`Dataset "${name}" not found.`);
    const committed = previous && options.committedReplay?.(previous);
    if (committed) { options.beforePublish?.(); return committed; }
    if (previous && options.replay?.(previous.dataset)) {
      options.beforePublish?.();
      return previous;
    }
    if (mode === "new" && previous) throw new Error(`Dataset "${name}" already exists.`);
    if (options.expectedHead !== undefined && previous?.revision !== options.expectedHead) {
      throw new Error(`Dataset revision conflict: current head is ${previous?.revision ?? "absent"}.`);
    }
    const now = new Date().toISOString();
    const dataset: Dataset = previous ? structuredClone(previous.dataset) : {
      name, id: randomUUID(), category: "custom", description: "", createdAt: now, updatedAt: now, version: 0, cases: [],
    };
    update(dataset);
    if (origin === "replace" && previous) {
      const originals = new Map(previous.dataset.cases.map(row => [row.id, row]));
      for (const row of dataset.cases) {
        const original = originals.get(row.id);
        if (original?.source?.format === "amc.reviewed-trace/v1" && hash(original) !== hash(row)) {
          delete row.evidence;
          delete row.source;
        }
      }
    }
    validateCases(dataset.cases);
    if (previous && hash(dataset) === previous.contentDigest && origin !== "rollback") return previous;
    dataset.updatedAt = now;
    dataset.version = (previous?.dataset.version ?? 0) + 1;
    const next = makeRevision(dataset, previous?.revision ?? null, origin, options.sourceDigest);
    if (!options.dryRun) {
      if (previous?.origin === "legacy") {
        const original = readFileSync(path);
        if (sha256Hex(original) !== previous.sourceDigest) throw new Error("Legacy dataset changed during migration.");
        const archive = checkedPath(objectPath(path, previous.revision) + ".legacy");
        if (!existsSync(archive)) writeFileAtomic(archive, original, 0o600);
        else if (sha256Hex(readFileSync(archive)) !== previous.sourceDigest) throw new Error("Legacy dataset archive differs.");
        saveObject(path, previous);
      }
      saveObject(path, next);
      options.beforePublish?.();
      writeFileAtomic(path, JSON.stringify({ ...dataset, datasetRevision: next.revision }, null, 2), 0o600);
    }
    return next;
  };
  if (options.dryRun) return operation();
  return withControlFileLock({ root: dirname(path), name: "dataset-" + sha256Hex(name), operation });
}

export function rollbackDataset(workspace: string, name: string, target: string, expectedHead: string): DatasetRevision {
  const snapshot = readDatasetRevision(workspace, name, target);
  return editDataset(workspace, name, "existing", "rollback", dataset => {
    for (const key of Object.keys(dataset)) delete dataset[key];
    Object.assign(dataset, structuredClone(snapshot.dataset));
  }, { expectedHead, sourceDigest: target });
}

export function compareDatasetRevisions(left: DatasetRevision, right: DatasetRevision) {
  if (left.dataset.id !== right.dataset.id || left.dataset.name !== right.dataset.name) throw new Error("Dataset identity mismatch.");
  const before = new Map(left.dataset.cases.map(row => [row.id, row]));
  const after = new Map(right.dataset.cases.map(row => [row.id, row]));
  return {
    left: left.revision, right: right.revision,
    added: [...after.keys()].filter(id => !before.has(id)), removed: [...before.keys()].filter(id => !after.has(id)),
    changed: [...before.entries()].filter(([id, row]) => after.has(id) && hash(row) !== hash(after.get(id))).map(([id]) => id),
    reordered: canonicalize([...before.keys()].filter(id => after.has(id))) !== canonicalize([...after.keys()].filter(id => before.has(id))),
  };
}

/** Publish a reviewed reference exactly once, rechecking admission under the dataset lock. */
export function appendReviewedDatasetCase(workspace: string, name: string, expectedHead: string, example: DatasetCase,
  beforePublish?: () => void): DatasetRevision {
  const frozen = structuredClone(example);
  return editDataset(workspace, name, "existing", "append", dataset => { dataset.cases.push(frozen); }, {
    expectedHead, beforePublish, sourceDigest: hash(["reviewed-case", expectedHead, frozen]),
    committedReplay: currentRevision => {
      const operation = hash(["reviewed-case", expectedHead, frozen]);
      let row = currentRevision;
      while (row.revision !== expectedHead && row.parent !== null) {
        if (row.parent === expectedHead && row.origin === "append" && row.sourceDigest === operation &&
            row.dataset.cases.some(c => c.id === frozen.id && hash(c) === hash(frozen))) return row;
        row = readObject(datasetFile(workspace, name), row.parent);
      }
      if (currentRevision.dataset.cases.some(c => c.id === frozen.id)) throw new Error("Reviewed example ID conflicts with existing content or publication.");
      return null;
    },
  });
}
