/**
 * Reconstruct only the historical reference text needed for a held A4 comparison.
 * Each step undoes one register revision. A mismatch must never show a partial comparison.
 * This data is historical and never feeds the compiler, the calendar or current legal guidance.
 */
import { REGULATORY_REGISTER, type RegulatoryRegister } from "../../compliance/regulatory/index.js";
import { digestOf } from "../digest.js";
import history from "./registerHistory.json" with { type: "json" };

type Revision = { digest: string; policy?: RegulatoryRegister["policy"]; entries: Record<string, Record<string, unknown> | null | undefined> };
type Entry = RegulatoryRegister["entries"][number];

function restoreRegister(digest: string): RegulatoryRegister {
  let previous = structuredClone(REGULATORY_REGISTER);
  for (const step of history as Revision[]) {
    const entries = previous.entries.flatMap(entry => {
      const delta = step.entries[entry.id];
      if (delta === undefined) return [entry];
      if (delta === null) return []; // entry added after this revision
      for (const [field, value] of Object.entries(delta)) {
        if (value === null) Reflect.deleteProperty(entry, field);
        else Reflect.set(entry, field, value);
      }
      return [entry];
    });
    previous = { ...previous, entries, policy: step.policy ?? previous.policy };
    if (digestOf(previous) !== step.digest) throw new Error("Unverified reference history");
    if (step.digest === digest) return previous;
  }
  throw new Error("Unrecognized register revision");
}

function changedFields<T extends Entry | RegulatoryRegister["policy"]>(before: T | undefined, after: T) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after)]);
  return [...keys].sort().flatMap(field => {
    const previous: unknown = before?.[field as keyof T] ?? null;
    const updated: unknown = after[field as keyof T] ?? null;
    return digestOf(previous) === digestOf(updated) ? [] : [{ field, previous, updated }];
  });
}

export function compareRegisters(original: string, updated: string) {
  const current = REGULATORY_REGISTER;
  if (digestOf(current) !== updated) throw new Error("Unverified current register");
  const prior = original === updated ? current : restoreRegister(original);
  const previous = new Map(prior.entries.map(row => [row.id, row]));
  const changes = current.entries.flatMap(row => {
    const old = previous.get(row.id);
    const fields = changedFields(old, row);
    previous.delete(row.id);
    return fields.length ? [{ id: row.id, title: row.instrument, stations: row.stations, added: !old, fields }] : [];
  });
  if (previous.size) throw new Error("A removed reference needs a full review");
  const addedHosts = current.policy.officialHosts.filter(host => !prior.policy.officialHosts.includes(host));
  const removedHosts = prior.policy.officialHosts.filter(host => !current.policy.officialHosts.includes(host));
  const policyChanges = changedFields(prior.policy, current.policy).filter(item => item.field !== "officialHosts");
  return { original, updated, addedHosts, removedHosts, policyChanges, changes };
}
