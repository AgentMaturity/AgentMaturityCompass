/**
 * What went out through AMC, as its signed records say (docs/WHAT_LEAVES.md). A record holds the name of a site and never what
 * was sent there. AMC reads only rows whose signature it checked, and it says so when it cannot.
 */
import { eventMeta } from "../claims/evidenceProvenance.js";
import { readVerifiedNativeRows } from "../observability/usageReport.js";
import { siteOfRow } from "../sandbox/egress/reachedList.js";
import type { EvidenceEvent } from "../types.js";
import { aiName } from "../you/aboutYouCompanies.js";
import { usualBase } from "../llm/workspaceAis.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { companyOf, hostOf, isHere } from "./leaves.js";

interface WentTo {
  readonly kind: "ai" | "site" | "message";
  readonly place: string;
  readonly times: number;
  /** How often AMC refused it. */
  readonly refused: number;
  readonly last: number;
}
export interface WentOut { readonly since: number; readonly until: number; readonly known: boolean; readonly places: readonly WentTo[]; readonly more: number }

const SITE_ROWS: readonly unknown[] = ["NATIVE_WEB_EGRESS", "NATIVE_SHELL_EGRESS", "PAGE_ASKED", "SEARCH_TESTED", "BRANCH_SEND_INTENDED"];
const MOST = 200, NEVER_LEFT = new Set(["stub", "ondevice"]);
const addressOf = (route: unknown): string | null => typeof route === "object" && route !== null && "baseUrl" in route ? word(route.baseUrl) : null;
/** An AI on a computer of the person: null when it runs on this one, else the name of the other computer. */
function elsewhere(ai: string, route: unknown): string | null {
  const address = addressOf(route);
  return address === null || isHere(hostOf(address)) ? null : `${aiName(ai)} on ${hostOf(address)}`;
}
const word = (value: unknown): string | null => typeof value === "string" && value !== "" && value.length <= 253 ? value : null;

function placeOf(workspace: string, row: EvidenceEvent): (Pick<WentTo, "kind" | "place"> & { readonly refused: boolean }) | null {
  const meta = eventMeta(row);
  if (row.event_type === "request/header") {
    const ai = word(meta.providerId);
    if (ai === null || NEVER_LEFT.has(ai)) return null;
    if ((STUDIO_LOCAL_PROVIDERS as readonly string[]).includes(ai)) {
      const place = elsewhere(ai, meta.physicalRoute);
      return place === null ? null : { kind: "ai", place, refused: false };
    }
    // An owner can give a company another address (src/llm/workspaceAis.ts). Then the words went there and not to the company.
    const address = addressOf(meta.physicalRoute), usual = usualBase(ai);
    if (address !== null && usual !== null && hostOf(address) !== hostOf(usual)) return isHere(hostOf(address)) ? null : { kind: "ai", place: `${aiName(ai)} at ${hostOf(address)}`, refused: false };
    return { kind: "ai", place: companyOf(ai) === aiName(ai) ? aiName(ai) : `${aiName(ai)} (${companyOf(ai)})`, refused: false };
  }
  if (SITE_ROWS.includes(meta.auditType)) {
    // What a person did holds the site in the content of its row.
    const found = siteOfRow(workspace, row);
    return found === null || isHere(found.site) ? null : { kind: "site", place: found.site, refused: !found.through };
  }
  // Written before the words for a picture go to OpenAI (src/llm/companyPictures.ts).
  if (meta.auditType === "PICTURE_INTENDED") return { kind: "ai", place: aiName("openai"), refused: false };
  if (meta.auditType === "INTEGRATION_DISPATCHED") {
    const channel = word(meta.channelId);
    return channel === null ? null : { kind: "message", place: channel, refused: false };
  }
  return null;
}

export function wentOut(workspace: string, since: number, until: number): WentOut {
  let rows: { readonly ts: number; readonly found: ReturnType<typeof placeOf> }[];
  try { rows = readVerifiedNativeRows(workspace).rows.filter(({ ts }) => ts >= since && ts <= until).map(row => ({ ts: row.ts, found: placeOf(workspace, row) })); }
  catch { return { since, until, known: false, places: [], more: 0 }; }
  const places = new Map<string, WentTo>();
  for (const { ts, found } of rows) {
    if (found === null) continue;
    const { kind, place, refused } = found, key = `${kind} ${place}`, before = places.get(key) ?? { kind, place, times: 0, refused: 0, last: 0 };
    places.set(key, { ...before, times: before.times + (refused ? 0 : 1), refused: before.refused + (refused ? 1 : 0), last: Math.max(before.last, ts) });
  }
  const all = [...places.values()].sort((a, b) => b.last - a.last);
  return { since, until, known: true, places: all.slice(0, MOST), more: Math.max(0, all.length - MOST) };
}
