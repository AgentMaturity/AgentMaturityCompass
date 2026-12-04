import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

const token = z.string().min(1).max(160);
const time = z.number().int().nonnegative().safe();
const value = z.union([z.string().min(1).max(160), z.number().finite()]);
const identity = z.strictObject({
  project: token,
  model: token,
  version: token,
  id: token,
  at: time,
});
const prediction = identity.extend({
  prediction: value,
  cohort: token,
  categories: z
    .record(z.string().min(1).max(100), token.nullable())
    .default({}),
  numbers: z
    .record(z.string().min(1).max(100), z.number().finite().nullable())
    .optional(),
  failureTraceId: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .optional(),
});
const actual = identity.extend({ actual: value });
const request = z.strictObject({
  schema: z.literal("amc.prediction-study/v1"),
  project: token,
  model: token,
  version: token,
  task: z.enum(["classification", "regression"]),
  baseline: z.tuple([time, time]),
  current: z.tuple([time, time]),
  asOf: time,
  minCohort: z.number().int().min(2).max(10000),
  features: z.array(token).max(24),
  numericFeatures: z.array(token).max(24).optional(),
  predictions: z.array(prediction).max(50000),
  actuals: z.array(actual).max(100000),
});

type Prediction = z.infer<typeof prediction>;
type Actual = z.infer<typeof actual>;
const keyOf = (row: Prediction | Actual) =>
  canonicalize([row.project, row.model, row.version, row.id]);
function frequencies(values: (string | null)[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const v of values)
    if (v !== null) counts.set(v, (counts.get(v) ?? 0) + 1);
  return counts;
}
function compareFeature(
  a: (string | null)[],
  b: (string | null)[],
  min: number
) {
  const left = frequencies(a),
    right = frequencies(b);
  const n = [...left.values()].reduce((x, y) => x + y, 0),
    m = [...right.values()].reduce((x, y) => x + y, 0);
  const keys = new Set([...left.keys(), ...right.keys()]);
  let distance: number | null = null;
  if (n >= min && m >= min) {
    distance = 0;
    for (const k of keys)
      distance +=
        Math.abs((left.get(k) ?? 0) / n - (right.get(k) ?? 0) / m) / 2;
  }
  return {
    baselineKnown: n,
    currentKnown: m,
    baselineMissing: a.length - n,
    currentMissing: b.length - m,
    totalVariation: distance,
  };
}

/** Two-sample empirical CDF distance. Consume all ties on both sides before comparing the fractions. */
function compareNumbers(
  baseline: (number | null)[],
  current: (number | null)[],
  minimum: number
) {
  const known = (values: (number | null)[]) =>
    values.filter((v): v is number => v !== null).sort((a, b) => a - b);
  const a = known(baseline),
    b = known(current);
  let distance: number | null = null;
  if (a.length >= minimum && b.length >= minimum) {
    distance = 0;
    let i = 0,
      j = 0;
    while (i < a.length || j < b.length) {
      const next = Math.min(a[i] ?? Infinity, b[j] ?? Infinity);
      while (i < a.length && a[i] === next) i++;
      while (j < b.length && b[j] === next) j++;
      distance = Math.max(distance, Math.abs(i / a.length - j / b.length));
    }
  }
  return {
    method: "two-sample-kolmogorov-smirnov",
    distance,
    baselineKnown: a.length,
    currentKnown: b.length,
    baselineMissing: baseline.length - a.length,
    currentMissing: current.length - b.length,
  };
}

/** A complete, bounded local snapshot. Authorization selects a single project before any cohort or counter is produced. */
export function predictionCohortReport(raw: unknown, project: string) {
  const data = request.parse(raw),
    [b0, b1] = data.baseline,
    [c0, c1] = data.current;
  if (
    data.project !== project ||
    b0 >= b1 ||
    b1 > c0 ||
    c0 >= c1 ||
    c1 > data.asOf ||
    new Set([...data.features, ...(data.numericFeatures ?? [])]).size !==
      data.features.length + (data.numericFeatures?.length ?? 0)
  )
    throw new Error("Invalid project, time windows or feature list.");
  const scope = (row: Prediction | Actual) =>
    row.project === project &&
    row.model === data.model &&
    row.version === data.version;
  const validType = (v: string | number) =>
    typeof v === (data.task === "classification" ? "string" : "number");
  const predictions = new Map<string, Prediction>(),
    labels = new Map<string, Actual>();
  let duplicatePredictions = 0,
    duplicateActuals = 0;
  for (const row of data.predictions.filter(scope)) {
    if (!((row.at >= b0 && row.at < b1) || (row.at >= c0 && row.at < c1)))
      continue;
    if (!validType(row.prediction))
      throw new Error("Prediction value type differs from the selected task.");
    const k = keyOf(row),
      earlier = predictions.get(k);
    if (earlier && canonicalize(earlier) !== canonicalize(row))
      throw new Error("Conflicting predictions for one scoped identity.");
    if (earlier) duplicatePredictions++;
    else predictions.set(k, row);
  }
  for (const row of data.actuals.filter(scope)) {
    const k = keyOf(row),
      pred = predictions.get(k);
    if (!pred || row.at > data.asOf) continue;
    if (!validType(row.actual))
      throw new Error("Outcome value type differs from the selected task.");
    const earlier = labels.get(k);
    if (earlier && earlier.actual !== row.actual)
      throw new Error("Conflicting outcomes require a reviewed correction.");
    if (earlier) duplicateActuals++;
    if (!earlier || row.at < earlier.at) labels.set(k, row);
  }
  function measure(rows: Prediction[]) {
    const paired = rows.flatMap((p) => {
      const y = labels.get(keyOf(p));
      return y ? [{ p, y }] : [];
    });
    const score =
      paired.length < data.minCohort
        ? null
        : paired.reduce(
            (sum, { p, y }) =>
              sum +
              (data.task === "classification"
                ? Number(p.prediction === y.actual)
                : Math.abs(Number(p.prediction) - Number(y.actual))),
            0
          ) / paired.length;
    if (score !== null && !Number.isFinite(score))
      throw new Error("Outcome metric exceeds supported numeric range.");
    return {
      predictions: rows.length,
      labeled: paired.length,
      pending: rows.length - paired.length,
      score,
      outcomeCoverage: rows.length ? paired.length / rows.length : null,
      linkedFailedTraces:
        rows.length >= data.minCohort
          ? new Set(rows.map((p) => p.failureTraceId).filter(Boolean)).size
          : null,
    };
  }
  const all = [...predictions.values()],
    baseline = all.filter((p) => p.at < b1),
    current = all.filter((p) => p.at >= c0);
  const groups = new Map<
    string,
    { baseline: Prediction[]; current: Prediction[] }
  >();
  for (const row of all) {
    const group = groups.get(row.cohort) ?? { baseline: [], current: [] };
    (row.at < b1 ? group.baseline : group.current).push(row);
    groups.set(row.cohort, group);
  }
  const cohorts = [...groups.entries()]
    .filter(
      ([, group]) =>
        group.baseline.length >= data.minCohort &&
        group.current.length >= data.minCohort
    )
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cohort, g]) => ({
      cohort,
      baseline: measure(g.baseline),
      current: measure(g.current),
    }));
  const ownValue = <T>(map: Record<string, T | null> | undefined, key: string): T | null =>
    map && Object.hasOwn(map, key) ? map[key] ?? null : null;
  const drift = data.features.map((feature) => ({
    feature,
    ...compareFeature(
      baseline.map((p) => ownValue(p.categories, feature)),
      current.map((p) => ownValue(p.categories, feature)),
      data.minCohort
    ),
  }));
  const predictionDrift =
    data.task === "classification"
      ? compareFeature(
          baseline.map((p) => String(p.prediction)),
          current.map((p) => String(p.prediction)),
          data.minCohort
        )
      : compareNumbers(
          baseline.map((p) => Number(p.prediction)),
          current.map((p) => Number(p.prediction)),
          data.minCohort
        );
  const numericDrift = (data.numericFeatures ?? []).map((feature) => ({
    feature,
    ...compareNumbers(
      baseline.map((p) => ownValue(p.numbers, feature)),
      current.map((p) => ownValue(p.numbers, feature)),
      data.minCohort
    ),
  }));
  return {
    schema: "amc.prediction-monitor/v1",
    project,
    model: data.model,
    version: data.version,
    baselineWindow: data.baseline,
    currentWindow: data.current,
    asOf: data.asOf,
    minCohort: data.minCohort,
    metric: data.task === "classification" ? "accuracy" : "mean-absolute-error",
    baseline: measure(baseline),
    current: measure(current),
    cohorts,
    suppressedCohorts: groups.size - cohorts.length,
    drift,
    predictionDrift,
    ...(data.numericFeatures ? { numericDrift } : {}),
    duplicatePredictions,
    duplicateActuals,
    snapshotDigest: sha256Hex(
      canonicalize({
        definition: {
          project,
          model: data.model,
          version: data.version,
          task: data.task,
          baseline: data.baseline,
          current: data.current,
          asOf: data.asOf,
          minCohort: data.minCohort,
          features: data.features,
          ...(data.numericFeatures ? { numericFeatures: data.numericFeatures } : {}),
        },
        predictions: [...predictions.entries()].sort(),
        actuals: [...labels.entries()].sort(),
      })
    ),
  };
}
