/**
 * What went out through AMC, as its signed records say (docs/WHAT_LEAVES.md). A record holds the name of a site and never what
 * was sent there. AMC reads only rows whose signature it checked, and it says so when it cannot.
 */
import { eventMeta } from "../claims/evidenceProvenance.js";
import { readVerifiedNativeRows } from "../observability/usageReport.js";
import { aiName } from "../you/aboutYouCompanies.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { companyOf, hostOf, isHere } from "./leaves.js";

export interface WentTo {
  readonly kind: "ai" | "site" | "message";
  readonly place: string;
  readonly times: number;
  /** How often AMC refused it. */
  readonly refused: number;
  readonly last: number;
}
export interface WentOut { readonly since: number; readonly until: number; readonly known: boolean; readonly places: readonly WentTo[]; readonly more: number }

const MOST = 200, NEVER_LEFT = new Set(["stub", "ondevice"]);
/** An AI on a computer of the person: null when it runs on this one, else the name of the other computer. */
function elsewhere(ai: string, route: unknown): string | null {
  const address = typeof route === "object" && route !== null && "baseUrl" in route ? word(route.baseUrl) : null;
  return address === null || isHere(hostOf(address)) ? null : `${aiName(ai)} on ${hostOf(address)}`;
}
const word = (value: unknown): string | null => typeof value === "string" && value !== "" && value.length <= 253 ? value : null;

function placeOf(row: { readonly event_type: string; readonly meta_json: string }): (Pick<WentTo, "kind" | "place"> & { readonly refused: boolean }) | null {
  const meta = eventMeta(row);
  if (row.event_type === "request/header") {
    const ai = word(meta.providerId);
    if (ai === null || NEVER_LEFT.has(ai)) return null;
    if ((STUDIO_LOCAL_PROVIDERS as readonly string[]).includes(ai)) {
      const place = elsewhere(ai, meta.physicalRoute);
      return place === null ? null : { kind: "ai", place, refused: false };
    }
    return { kind: "ai", place: companyOf(ai) === aiName(ai) ? aiName(ai) : `${aiName(ai)} (${companyOf(ai)})`, refused: false };
  }
  if (meta.auditType === "NATIVE_WEB_EGRESS" || meta.auditType === "NATIVE_SHELL_EGRESS") {
    const host = word(meta.host);
    // An open tunnel writes a second row about the same call, with the address it reached.
    return host === null || (meta.connectedAddress ?? null) !== null ? null : { kind: "site", place: host, refused: meta.decision !== "allow" };
  }
  if (meta.auditType === "INTEGRATION_DISPATCHED") {
    const channel = word(meta.channelId);
    return channel === null ? null : { kind: "message", place: channel, refused: false };
  }
  return null;
}

export function wentOut(workspace: string, since: number, until: number): WentOut {
  let rows: ReturnType<typeof readVerifiedNativeRows>["rows"];
  try { ({ rows } = readVerifiedNativeRows(workspace)); } catch { return { since, until, known: false, places: [], more: 0 }; }
  const places = new Map<string, WentTo>();
  for (const row of rows) {
    if (row.ts < since || row.ts > until) continue;
    const found = placeOf(row);
    if (found === null) continue;
    const { kind, place, refused } = found, key = `${kind} ${place}`, before = places.get(key) ?? { kind, place, times: 0, refused: 0, last: 0 };
    places.set(key, { ...before, times: before.times + (refused ? 0 : 1), refused: before.refused + (refused ? 1 : 0), last: Math.max(before.last, row.ts) });
  }
  const all = [...places.values()].sort((a, b) => b.last - a.last);
  return { since, until, known: true, places: all.slice(0, MOST), more: Math.max(0, all.length - MOST) };
}
