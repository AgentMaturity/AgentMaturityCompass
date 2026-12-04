import { z } from "zod";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
const id = z.string().min(1).max(160);
const finite = z.number().finite().min(-1e10).max(1e10);
const row = z.strictObject({
  project: id,
  model: id,
  version: id,
  id,
  vector: z.array(finite).min(2).max(512),
  explanation: z
    .strictObject({
      method: id,
      model: id,
      version: id,
      sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
      weights: z.record(id, finite),
    })
    .optional(),
});
const schema = z.strictObject({
  schema: z.literal("amc.embedding-snapshot/v1"),
  project: id,
  model: id,
  version: id,
  features: z.array(id).min(2).max(512),
  rows: z.array(row).min(1).max(10000),
});
const selection = z.strictObject({
  project: id,
  seed: z.number().int().min(0).max(0xffffffff),
  anchor: id,
  neighbors: z.number().int().min(1).max(100),
  maxRows: z.number().int().min(2).max(1000),
});
export type CohortSelection = z.infer<typeof selection>;

/** Identity of the exact scoped feature vector to which a supplied attribution applies. */
export function embeddingInputDigest(
  project: string,
  model: string,
  version: string,
  id: string,
  features: string[],
  vector: number[]
) {
  return sha256Hex(
    canonicalize({ project, model, version, id, features, vector })
  );
}

/** A seeded two-axis random projection is a display coordinate. Neighbor membership uses original Euclidean distances. */
export function embeddingCohort(raw: unknown, input: CohortSelection) {
  const source = schema.parse(raw),
    query = selection.parse(input);
  if (
    source.project !== query.project ||
    new Set(source.features).size !== source.features.length
  )
    throw new Error("Project or feature mapping mismatch.");
  const rows = source.rows.filter(
    (r) =>
      r.project === source.project &&
      r.model === source.model &&
      r.version === source.version
  );
  const byId = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    if (r.vector.length !== source.features.length || byId.has(r.id))
      throw new Error("Duplicate example or feature dimension mismatch.");
    byId.set(r.id, r);
  }
  const anchor = byId.get(query.anchor);
  if (!anchor)
    throw new Error("Anchor unavailable in the selected model and project.");
  const order = (s: string) => sha256Hex(canonicalize([query.seed, s]));
  const sample = rows
    .filter((r) => r.id !== anchor.id)
    .map((r) => ({ r, key: order(r.id) }))
    .sort((a, b) => a.key.localeCompare(b.key))
    .slice(0, query.maxRows - 1)
    .map(({ r }) => r);
  const coeff = (axis: number, name: string) =>
    parseInt(
      sha256Hex(canonicalize([query.seed, axis, name])).slice(0, 2),
      16
    ) %
      2 ===
    0
      ? 1
      : -1;
  const axes = [0, 1].map((axis) =>
    source.features.map((f) => coeff(axis, f) / Math.sqrt(2))
  );
  const coords = (vec: number[]) =>
    axes.map((a) => a.reduce((s, c, i) => s + c * vec[i]!, 0));
  const project = (r: typeof anchor) => {
    const explanation = r.explanation;
    const inputDigest = embeddingInputDigest(
      r.project,
      r.model,
      r.version,
      r.id,
      source.features,
      r.vector
    );
    const admitted =
      explanation &&
      explanation.sourceDigest === inputDigest &&
      explanation.model === r.model &&
      explanation.version === r.version &&
      Object.keys(explanation.weights).every((f) =>
        source.features.includes(f)
      );
    return {
      id: r.id,
      inputDigest,
      coordinates: coords(r.vector),
      originalDistance: Math.sqrt(
        r.vector.reduce((sum, v, i) => sum + (v - anchor.vector[i]!) ** 2, 0)
      ),
      explanation: admitted ? explanation : null,
      explanationStatus: !explanation
        ? "absent"
        : admitted
        ? "provided"
        : "stale or incompatible",
    };
  };
  const selected = sample
    .map(project)
    .sort(
      (a, b) =>
        a.originalDistance - b.originalDistance || a.id.localeCompare(b.id)
    )
    .slice(0, query.neighbors);
  const rowsDigest = sha256Hex(
    canonicalize([...byId.keys()].sort().map((k) => byId.get(k)))
  );
  return {
    schema: "amc.embedding-selection/v1",
    project: source.project,
    model: source.model,
    version: source.version,
    sourceDigest: rowsDigest,
    featureMappingDigest: sha256Hex(canonicalize(source.features)),
    method: "seeded-random-sign-projection/v1",
    distance: "euclidean",
    seed: query.seed,
    eligible: rows.length,
    sampled: sample.length + 1,
    anchor: project(anchor),
    neighbors: selected,
    membershipDigest: sha256Hex(
      canonicalize([
        source.project,
        rowsDigest,
        query,
        selected.map((r) => r.id),
      ])
    ),
  };
}
