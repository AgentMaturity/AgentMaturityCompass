import { z } from "zod";
import { readContained, writeContained } from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";

const id = z.string().min(1).max(200);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const decimal = z.string().regex(/^(0|[1-9]\d{0,11})(\.\d{1,9})?$/);
const count = z.number().int().nonnegative().safe();
const rate = z.strictObject({
  provider: id,
  model: id,
  effectiveMs: count,
  currency: z.literal("USD"),
  inputPerMillion: decimal,
  outputPerMillion: decimal,
  cacheReadPerMillion: decimal.optional(),
  cacheWritePerMillion: decimal.optional(),
});
const bookSchema = z.strictObject({
  schema: z.literal("amc.price-book/v1"),
  project: id,
  source: id,
  rates: z.array(rate).min(1).max(4096),
});
export const usageChargeSchema = z.strictObject({
  project: id,
  provider: id,
  model: id,
  atMs: count,
  attemptId: id,
  inputTokens: count.optional(),
  outputTokens: count.optional(),
  cacheReadTokens: count.optional(),
  cacheWriteTokens: count.optional(),
  reasoningTokens: count.optional(),
  reportedAmount: decimal.optional(),
  currency: z.string().min(1).max(3).optional(),
});
export type UsageCharge = z.infer<typeof usageChargeSchema>;
function bookDir(project: string) {
  return ".amc/observability/price-books/" + sha256Hex(id.parse(project));
}
function validated(raw: unknown) {
  const book = bookSchema.parse(raw);
  const seen = new Set<string>();
  for (const row of book.rates) {
    const identity = canonicalize([row.provider, row.model, row.effectiveMs]);
    if (seen.has(identity))
      throw new Error("Duplicate effective rate for provider and model.");
    seen.add(identity);
  }
  return book;
}
export function savePriceBook(workspace: string, raw: unknown) {
  const book = validated(raw);
  const bytes = canonicalize(book),
    revision = sha256Hex(bytes);
  writeContained(
    workspace,
    bookDir(book.project) + "/" + revision + ".json",
    bytes,
    0o600
  );
  return { revision, project: book.project, rates: book.rates.length };
}
function nano(value: string): bigint {
  const [whole, fraction] = value.split(".");
  return (
    BigInt(whole!) * 1_000_000_000n + BigInt((fraction ?? "").padEnd(9, "0"))
  );
}
function usd(total: bigint) {
  const digits = total.toString().padStart(16, "0");
  return (digits.slice(0, -15) + "." + digits.slice(-15))
    .replace(/0+$/, "")
    .replace(/\.$/, "");
}

/** Rate units are decimal USD per million tokens. Cache tokens are input subsets; reasoning tokens are an output subset. */
export function quoteProjectUsage(
  workspace: string,
  revision: string,
  supplied: UsageCharge
) {
  const usage = usageChargeSchema.parse(supplied);
  return quote(usage, revision, loadBook(workspace, usage.project, revision));
}
function loadBook(workspace: string, project: string, revision: string) {
  const bytes = readContained(
    workspace,
    bookDir(project) + "/" + digest.parse(revision) + ".json",
    4 * 1024 * 1024
  );
  const book = validated(parseCanonicalJson(bytes));
  if (sha256Hex(bytes) !== revision || book.project !== project)
    throw new Error("Price book digest or scope differs.");
  return book;
}
function quote(
  usage: UsageCharge,
  revision: string,
  book: ReturnType<typeof validated>
) {
  const receipt = {
    schema: "amc.usage-charge/v1",
    project: usage.project,
    attemptId: usage.attemptId,
    priceRevision: revision,
    usageDigest: sha256Hex(canonicalize(usage)),
  };
  const unavailable = (reason: string) => ({
    ...receipt,
    basis: "unknown" as const,
    amountUsd: null,
    reason,
  });
  if (usage.reportedAmount !== undefined) {
    if (usage.currency !== "USD")
      return unavailable("reported currency unavailable or unsupported");
    return {
      ...receipt,
      basis: "reported" as const,
      amountUsd: usage.reportedAmount,
      reason: null,
    };
  }
  if (usage.inputTokens === undefined || usage.outputTokens === undefined)
    return unavailable("incomplete token usage");
  const read = usage.cacheReadTokens ?? 0,
    write = usage.cacheWriteTokens ?? 0;
  if (
    read + write > usage.inputTokens ||
    (usage.reasoningTokens ?? 0) > usage.outputTokens
  )
    return unavailable("token subsets exceed totals");
  const entry = book.rates
    .filter(
      (r) =>
        r.provider === usage.provider &&
        r.model === usage.model &&
        r.effectiveMs <= usage.atMs
    )
    .sort((a, b) => b.effectiveMs - a.effectiveMs)[0];
  if (!entry)
    return unavailable("no effective rate for this provider and model");
  if (
    (read && entry.cacheReadPerMillion === undefined) ||
    (write && entry.cacheWritePerMillion === undefined)
  )
    return unavailable("missing cache rate");
  const charge =
    BigInt(usage.inputTokens - read - write) * nano(entry.inputPerMillion) +
    BigInt(usage.outputTokens) * nano(entry.outputPerMillion) +
    BigInt(read) * nano(entry.cacheReadPerMillion ?? "0") +
    BigInt(write) * nano(entry.cacheWritePerMillion ?? "0");
  return {
    ...receipt,
    basis: "estimated" as const,
    amountUsd: usd(charge),
    effectiveMs: entry.effectiveMs,
    reason: null,
  };
}

/** Each attempted execution can be settled once. Two conflicting reports for one ID require reconciliation. */
export function reconcileProjectUsage(
  workspace: string,
  revision: string,
  project: string,
  raw: unknown
) {
  const input = z.array(usageChargeSchema).max(4096).parse(raw);
  const attempts = new Map<string, UsageCharge>();
  const received = new Set<string>();
  const book = loadBook(workspace, project, revision);
  let duplicates = 0;
  let updates = 0;
  for (const usage of input) {
    if (usage.project !== project)
      throw new Error("The usage row belongs to another project.");
    const receiptDigest = sha256Hex(canonicalize(usage));
    if (received.has(receiptDigest)) {
      duplicates++;
      continue;
    }
    received.add(receiptDigest);
    const previous = attempts.get(usage.attemptId);
    if (!previous) {
      attempts.set(usage.attemptId, usage);
      continue;
    }
    // A late receipt can fill absent fields. A changed reported fact requires explicit correction.
    for (const key of Object.keys(usage) as (keyof UsageCharge)[]) {
      if (previous[key] !== undefined && previous[key] !== usage[key])
        throw new Error("Conflicting usage for one attempt.");
    }
    attempts.set(usage.attemptId, { ...previous, ...usage });
    updates++;
  }
  const charges = [...attempts.values()].map((usage) =>
    quote(usage, revision, book)
  );
  let reported = 0n,
    estimated = 0n;
  for (const charge of charges) {
    if (charge.amountUsd !== null) {
      const [whole, fraction] = charge.amountUsd.split(".");
      const amount = BigInt(whole! + (fraction ?? "").padEnd(15, "0"));
      if (charge.basis === "reported") reported += amount;
      else estimated += amount;
    }
  }
  return {
    project,
    revision,
    attempts: attempts.size,
    duplicates,
    updates,
    unknown: charges.filter((r) => r.basis === "unknown").length,
    reportedSubtotalUsd: usd(reported),
    estimatedSubtotalUsd: usd(estimated),
    charges,
  };
}
