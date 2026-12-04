import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { z } from "zod";
import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import { readContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { assertNoDuplicateJsonKeys, canonicalize } from "../utils/json.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { readProjectCostWindow, type CostRecord } from "./costTracker.js";
import { costScale, costUnits, formatUsd } from "./watchCostDecimal.js";

const label = z.string().min(1).max(256);
const ms = z.number().int().nonnegative().safe();
const currency = z.string().regex(/^[A-Z]{3}$/);
const magnitude = "(?:0|[1-9][0-9]{0,17})(?:\\.[0-9]{1,18})?";
const amount = z.string().regex(new RegExp("^-?" + magnitude + "$"));
const statementSchema = z.strictObject({
  schema: z.literal("amc.itemized-invoice/v1"),
  id: label,
  projectId: label,
  agentId: label,
  provider: label,
  fromMs: ms,
  untilMs: ms,
  complete: z.boolean(),
  lines: z
    .array(
      z.strictObject({
        id: label,
        receiptId: label.nullable(),
        atMs: ms,
        amount: amount.nullable(),
        currency: currency.nullable(),
      })
    )
    .max(4096),
});
type Invoice = z.infer<typeof statementSchema>;
const fxSchema = z.strictObject({
  schema: z.literal("amc.invoice-fx/v1"),
  source: label,
  rates: z
    .array(
      z.strictObject({
        currency,
        fromMs: ms,
        untilMs: ms,
        usdPerUnit: z.string().regex(new RegExp("^" + magnitude + "$")),
      })
    )
    .max(4096),
});
type Rate = z.infer<typeof fxSchema>["rates"][number];
type Options = {
  project: string;
  agent: string;
  sessionTokenFile: string;
  fx?: string;
};

function sourceFile(file: string) {
  const path = resolve(file);
  const bytes = readContained(
    realpathSync(dirname(path)),
    basename(path),
    4 * 1024 * 1024
  );
  let value: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    value = JSON.parse(text);
    assertNoDuplicateJsonKeys(text);
  } catch {
    throw new Error("Billing input must be valid, unambiguous UTF-8 JSON.");
  }
  return { value, sha256: sha256Hex(bytes) };
}

function rateIndex(rates: Rate[]) {
  const byCurrency = new Map<string, Rate[]>();
  for (const r of [...rates].sort((a, b) => a.fromMs - b.fromMs)) {
    if (
      r.currency === "USD" ||
      r.fromMs >= r.untilMs ||
      costUnits(r.usdPerUnit) === 0n
    )
      throw new Error("Invalid FX interval or positive conversion rate.");
    const group = byCurrency.get(r.currency) ?? [];
    if (group.length && group.at(-1)!.untilMs > r.fromMs)
      throw new Error("Overlapping FX intervals for one currency.");
    group.push(r);
    byCurrency.set(r.currency, group);
  }
  return byCurrency;
}

function distinctLines(lines: Invoice["lines"]) {
  const unique = new Map<string, Invoice["lines"][number]>();
  for (const line of lines) {
    const prior = unique.get(line.id);
    if (prior && canonicalize(prior) !== canonicalize(line))
      throw new Error("Conflicting invoice lines share an identifier.");
    unique.set(line.id, line);
  }
  return [...unique.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Read-only comparison of a scoped, owner-supplied itemized statement with retained Watch receipts. */
export function reconcileProjectInvoice(
  workspace: string,
  file: string,
  opts: Options
) {
  const actor = localObservabilityPrincipal(workspace, opts.sessionTokenFile);
  if (!actor.roles.includes("OWNER"))
    throw new Error(
      "Invoice reconciliation requires a tracked workspace owner."
    );
  const source = sourceFile(file),
    invoice = statementSchema.parse(source.value);
  if (invoice.projectId !== opts.project || invoice.agentId !== opts.agent)
    throw new Error("Invoice is outside the selected project and agent.");
  if (
    invoice.fromMs >= invoice.untilMs ||
    invoice.untilMs > Date.now() ||
    invoice.untilMs - invoice.fromMs > 366 * 86400_000
  )
    throw new Error("Supply a closed invoice period of at most 366 days.");
  if (
    invoice.lines.some(
      (l) => l.atMs < invoice.fromMs || l.atMs >= invoice.untilMs
    )
  )
    throw new Error("Invoice line outside the declared service period.");
  const fxFile = opts.fx === undefined ? null : sourceFile(opts.fx);
  const fx = fxFile && fxSchema.parse(fxFile.value),
    rates = rateIndex(fx?.rates ?? []);
  const uniqueLines = distinctLines(invoice.lines);
  const data = readProjectCostWindow(
    workspace,
    invoice,
    invoice.fromMs,
    invoice.untilMs,
    10_000
  );
  if (!data)
    throw new Error("Invoice scope exceeds the bounded receipt budget.");
  const unknownProvider = (r: CostRecord) =>
    !r.provider || r.provider === "unknown";
  const receipts = new Map(
    data.accepted
      .filter((r) => r.provider === invoice.provider && !unknownProvider(r))
      .map((r) => [r.id, r])
  );
  const uncertainTimes = new Set(data.incompleteFamilyTimes);

  const groups = new Map<
    string,
    { ids: string[]; amount: bigint; known: boolean }
  >();
  const unmapped: string[] = [];
  const lineAmounts = uniqueLines.map((line) => {
    const fxRate =
      line.currency === "USD" || line.currency === null
        ? null
        : rates
            .get(line.currency)
            ?.find((r) => r.fromMs <= line.atMs && line.atMs < r.untilMs);
    const factor =
      line.currency === "USD"
        ? costScale
        : fxRate
        ? costUnits(fxRate.usdPerUnit)
        : null;
    const converted =
      line.amount === null || factor === null
        ? null
        : (costUnits(line.amount) * factor) / costScale;
    if (line.receiptId === null) unmapped.push(line.id);
    else {
      const group = groups.get(line.receiptId) ?? {
        ids: [],
        amount: 0n,
        known: true,
      };
      group.ids.push(line.id);
      if (converted === null) group.known = false;
      else group.amount += converted;
      groups.set(line.receiptId, group);
    }
    return {
      id: line.id,
      receiptId: line.receiptId,
      amount: line.amount,
      currency: line.currency,
      atMs: line.atMs,
      amountUsd: converted === null ? null : formatUsd(converted),
      fxFromMs: fxRate?.fromMs ?? null,
    };
  });

  let comparedCount = 0,
    comparedInvoice = 0n,
    comparedWatch = 0n;
  const comparisons = [...new Set([...receipts.keys(), ...groups.keys()])]
    .sort()
    .map((receiptId) => {
      const row = receipts.get(receiptId),
        group = groups.get(receiptId);
      const reported =
        row?.costSource === "reported" &&
        row.costUsd !== null &&
        row.costComplete !== false &&
        !row.aggregateParent &&
        !uncertainTimes.has(row.ts)
          ? costUnits(row.costUsd)
          : null;
      const billed = group?.known ? group.amount : null;
      let state: string,
        delta: bigint | null = null;
      if (!row) state = "receipt-unavailable";
      else if (!group) state = "no-invoice-line";
      else if (reported === null) state = "receipt-incomplete";
      else if (billed === null) state = "invoice-amount-unavailable";
      else {
        delta = billed - reported;
        state = delta === 0n ? "matched" : "different";
        comparedCount++;
        comparedInvoice += billed;
        comparedWatch += reported;
      }
      return {
        receiptId,
        receiptSha256: row ? sha256Hex(canonicalize(row)) : null,
        lineIds: group?.ids ?? [],
        state,
        reportedUsd: reported === null ? null : formatUsd(reported),
        billedUsd: billed === null ? null : formatUsd(billed),
        deltaUsd: delta === null ? null : formatUsd(delta),
      };
    });
  const coverage = {
    completeStatement: invoice.complete,
    retainedFromMs: data.retainedFromMs,
    incompleteFamily: data.incompleteFamilyTimes.length,
    unscopedReceipts: data.unscopedTimes.length,
    unresolvedReceipts: data.unresolved.length,
    unknownProviderReceipts: data.accepted.filter(unknownProvider).length,
  };
  const complete =
    invoice.complete &&
    data.retainedFromMs !== null &&
    data.retainedFromMs <= invoice.fromMs &&
    !coverage.incompleteFamily &&
    !coverage.unscopedReceipts &&
    !coverage.unresolvedReceipts &&
    !coverage.unknownProviderReceipts &&
    !unmapped.length &&
    comparisons.every(
      (row) => row.state === "matched" || row.state === "different"
    );
  return {
    schema: "amc.invoice-reconciliation/v1",
    workspaceId: workspaceIdFromDirectory(workspace),
    actor: actor.userId,
    projectId: invoice.projectId,
    agentId: invoice.agentId,
    provider: invoice.provider,
    invoiceId: invoice.id,
    fromMs: invoice.fromMs,
    untilMs: invoice.untilMs,
    invoiceSha256: source.sha256,
    fxSha256: fxFile?.sha256 ?? null,
    fxSource: fx?.source ?? null,
    state: !complete
      ? "incomplete"
      : !comparisons.length
      ? "no-activity"
      : comparisons.some((r) => r.state === "different")
      ? "differences"
      : "matched",
    coverage,
    duplicateLineCount: invoice.lines.length - uniqueLines.length,
    unmappedLineIds: unmapped,
    lines: lineAmounts,
    receipts: comparisons,
    comparedCount,
    comparedInvoiceUsd: formatUsd(comparedInvoice),
    comparedReportedUsd: formatUsd(comparedWatch),
    periodDeltaUsd: complete
      ? formatUsd(comparedInvoice - comparedWatch)
      : null,
  };
}
