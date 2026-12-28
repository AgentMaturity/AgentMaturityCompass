/**
 * The limit that a person sets for himself for one month: what his chats, pictures and searches in this workspace cost since the first day, by
 * the calendar of this computer. It is a wish of one person and no rule, so the signed limits of the workspace stay.
 */
import { readDisplayEvents } from "../budgets/displayEvents.js";
import { ABOUT } from "../agent/runLimits.js";
import { aboutCost, requestsOf } from "../budgets/aboutUsage.js";
import { projectNativeCost, sentRequests } from "../budgets/nativeCostProjection.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { foldUsageReport } from "../observability/usageReport.js";
import { knowsPrice } from "../settings/chat/limits.js";
import { settingsFrom, settingsOf } from "../settings/settingsStore.js";
import type { EvidenceEvent } from "../types.js";
import { browserPerson, terminalPerson } from "../you/aboutYouPerson.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";
import { searchesUsd, withSearches } from "../budgets/searchCost.js";
import { picturesUsd } from "./monthPictures.js";

/** Nobody pays these by use: they run on this computer, or a plan covers them. */
const FREE: ReadonlySet<string> = new Set(["stub", "ondevice", "codex", "chatgpt", ...STUDIO_LOCAL_PROVIDERS]);
/** The smallest amount that `--stop max-cost-usd` can name. */
const SMALLEST = 0.000001;

export interface PersonMonth {
  readonly since: number;
  readonly usd: number;
  /** Requests whose AI did not say what they used. An estimate on the high side is in the sum for each (src/budgets/aboutUsage.ts). */
  readonly estimated: number;
  /** Requests that cost something, and nobody knows how much. */
  readonly uncounted: number;
}

interface Ai { readonly provider: string; readonly model: string | null }
const monthStart = (now: number): number => { const day = new Date(now); return new Date(day.getFullYear(), day.getMonth(), 1).getTime(); };
const dollars = (usd: number): string => Number.isInteger(usd) ? String(usd) : usd.toFixed(2);

/** What the person wants to spend in a month at most, or null. */
const monthLimit = (person: string | null, workspace: string): number | null =>
  person === null ? null : settingsOf(person, { workspace }).get("limit.month-usd");

/** Throws when a record does not check out: a sum that leaves something out would be too small. */
function monthOf(workspace: string, person: string, rows: readonly EvidenceEvent[], now: number): PersonMonth {
  const owners = new Map<string, string | null>();
  for (const { sessionId, principalId } of new NativeTaskDescriptors(workspace).scan()) if (sessionId !== null) owners.set(sessionId, browserPerson(principalId));
  // What a helper used belongs to the person of its chat.
  for (const { event_type, session_id, meta_json } of rows) if (event_type === "agent_delegation_started" && owners.has(session_id))
    owners.set(String((JSON.parse(meta_json) as { childSessionId?: unknown }).childSessionId), owners.get(session_id)!);
  const atTheTerminal = terminalPerson(workspace), since = monthStart(now);
  // There is no sign-in at a terminal, so its chats belong to the person whose computer this is.
  const mine = (sessionId: string): boolean => (owners.has(sessionId) ? owners.get(sessionId) : atTheTerminal) === person;
  let usd = picturesUsd(workspace, rows, person, since) + searchesUsd(rows, mine, since), uncounted = 0, estimated = 0;
  const requests = requestsOf(rows);
  for (const { key, cost } of foldUsageReport(rows, { since, until: now, by: "session", includeEval: true }, "signed-rows (unanchored)").buckets) {
    if (!mine(key)) continue;
    if (cost.status === "invalid") throw new Error("A request of this month does not check out.");
    const about = aboutCost(workspace, requests, cost);
    usd += about.attributedSubtotalUsd ?? 0;
    uncounted += about.unknownRequests;
    estimated += about.estimatedRequests;
  }
  return { since, usd, estimated, uncounted };
}

const paidRows = (workspace: string): readonly EvidenceEvent[] => sentRequests(readDisplayEvents(workspace), FREE);

/** For display, or null when AMC cannot count it. */
export function personMonth(workspace: string, person: string, now = Date.now()): PersonMonth | null {
  try { return monthOf(workspace, person, paidRows(workspace), now); } catch { return null; }
}

/** How much of the own limit is used, in whole percent, or null without a limit or a count. */
export function monthPercent(workspace: string, person: string | null): number | null {
  const limit = monthLimit(person, workspace), month = limit === null ? null : personMonth(workspace, person!);
  return month && Math.floor(month.usd / limit! * 100);
}

function monthUsedUp(limit: number, now: number): string {
  const name = (at: Date): string => at.toLocaleString("en-GB", { month: "long" }), day = new Date(now);
  return `You reached your limit of ${dollars(limit)} dollars for ${name(day)}. It starts again on 1 ${name(new Date(day.getFullYear(), day.getMonth() + 1, 1))}, or change it in Settings.`;
}
const MONTH_UNCOUNTED = "AMC could not count what you used this month, so it cannot hold your limit and did not send your message. Take the limit away in Settings to go on.";

interface Room { readonly limit: number; readonly left: number; /** What the chat cost so far, or null when nobody can tell. */ readonly sofar: number | null }

/** Null without a limit, and for an AI that nobody pays by use. `sessionId` null: a new chat. */
function roomFor(workspace: string, person: string | null, provider: string, sessionId: string | null, now: number): Room | null {
  const limit = monthLimit(person, workspace);
  if (limit === null || FREE.has(provider)) return null;
  try {
    const rows = paidRows(workspace), left = limit - monthOf(workspace, person!, rows, now).usd;
    if (sessionId === null) return { limit, left, sofar: 0 };
    const { attributedSubtotalUsd, status } = withSearches(rows, sessionId, aboutCost(workspace, requestsOf(rows), projectNativeCost(rows, sessionId)));
    return { limit, left, sofar: status === "complete" ? attributedSubtotalUsd : null };
  } catch { throw new NativeTaskServiceError("MONTH_UNCOUNTED", 409, MONTH_UNCOUNTED); }
}

/** Before a message goes out. */
export function assertMonth(workspace: string, person: string | null, provider: string, now = Date.now()): void {
  const room = roomFor(workspace, person, provider, null, now);
  if (room && room.left < SMALLEST) throw new NativeTaskServiceError("MONTH_USED_UP", 409, monthUsedUp(room.limit, now));
}

/** Before a picture. Its price is known, so it has to fit into what is left. */
export function assertMonthHas(workspace: string, person: string | null, provider: string, usd: number, now = Date.now()): void {
  assertMonth(workspace, person, provider, now);
  const room = roomFor(workspace, person, provider, null, now);
  if (room && room.left < usd) throw new NativeTaskServiceError("MONTH_USED_UP", 409, `Less than ${Math.ceil(usd * 100)} cents are left of your limit for this month. Change it in Settings.`);
}

/**
 * What the next program of a chat may cost over the whole chat, or null when the month sets no stop there. It is the cost
 * of the chat so far plus what is left of the month, because the program counts from the first message.
 */
export function monthStop(workspace: string, person: string | null, ai: Ai, sessionId: string | null, now = Date.now()): number | null {
  const room = roomFor(workspace, person, ai.provider, sessionId, now);
  // The program would stop at once at a request that it cannot count. The month then only counts before each message.
  if (room === null || room.sofar === null || !knowsPrice(ai)) return null;
  return Math.max(SMALLEST, room.sofar + Math.max(0, room.left));
}

type Chat = Pick<NativeTaskDescriptor, "principalId" | "provider" | "model" | "sessionId" | "trial" | "detached">;
const personOf = ({ principalId, trial, detached }: Chat): string | null => trial || detached ? null : browserPerson(principalId); // work without a person has only the limits of the workspace
export const assertChatMonth = (workspace: string, chat: Chat): void => assertMonth(workspace, personOf(chat), chat.provider);
/** For the program behind a chat. Opening a chat sends nothing, so a month that is used up refuses only the message after it. */
export function chatMonthStop(workspace: string, chat: Chat): number | null {
  try { return monthStop(workspace, personOf(chat), chat, chat.sessionId); } catch { return null; }
}

/**
 * The stops of a program with the one of the month among them. The smaller price counts. These are the limits of a person, so
 * a stopped or failed request counts by an estimate and does not end the chat. One that the organisation set stays strict.
 */
export function withMonth(stop: readonly string[] | undefined, month: number | null): string[] | undefined {
  const all = pricedStops(stop, month), counts = all?.some(one => /^max-(?:tokens|cost-usd):/.test(one)), theirs = settingsFrom({});
  return !counts || all!.includes(ABOUT) || (["chat.stop-tokens", "chat.stop-usd", "limit.month-usd"] as const).some(id => theirs.source(id) === "organisation") ? all : [...all!, ABOUT];
}

function pricedStops(stop: readonly string[] | undefined, month: number | null): string[] | undefined {
  if (month === null) return stop && [...stop];
  const own = stop?.find(one => one.startsWith("max-cost-usd:")), price = own === undefined ? month : Math.min(Number(own.slice("max-cost-usd:".length)), month);
  return [...(stop ?? []).filter(one => one !== own), `max-cost-usd:${price.toFixed(6).replace(/\.?0+$/, "")}`];
}

/** One line for a terminal, or null without a limit. `ai`: the one that answers next. */
export function monthLine(workspace: string, person: string | null, ai?: Ai): string | null {
  const limit = monthLimit(person, workspace);
  if (limit === null) return null;
  const month = personMonth(workspace, person!);
  if (month === null) return "Your limit for a month: AMC could not count this month.";
  return `Your limit for a month: ${month.estimated > 0 ? "about " : ""}${month.usd.toFixed(2)} of ${dollars(limit)} dollars used since ${new Date(month.since).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}.${
    month.uncounted > 0 ? ` ${month.uncounted} requests have no known price and are not in it.` : ""}${
    ai && !FREE.has(ai.provider) && !knowsPrice(ai) ? " AMC does not know what this AI costs, so it cannot count it." : ""}`;
}
