import {
  REGULATORY_REGISTER, isOfficialSourceUrl,
  type RegulatoryRegisterEntry, type RegisterSource
} from "../compliance/regulatory/index.js";
import { questionForSource } from "./packReviewQuestions.js";

const day = 86_400_000;

function publicLink(source: RegisterSource) {
  if (!isOfficialSourceUrl(source.url)) return [];
  const url = new URL(source.url);
  if (url.username || url.password || url.port) return [];
  const { title, publisher, retrievedAt, fetched } = source;
  return [{ title, publisher, retrievedAt, fetched, host: url.hostname, url: url.href }];
}

/** Read-only directory. A station or market match alone never means an instrument applies.
 * Keep the directory out of the signed pack contents and out of model requests. */
export function packGuidance(starters: readonly { id: string }[], entries: readonly RegulatoryRegisterEntry[] = REGULATORY_REGISTER.entries, now = Date.now()) {
  const packs = new Set(starters.map(pack => pack.id));
  return entries.map(entry => {
    const { id, instrument, jurisdiction, lastReviewed, status, bindingForce } = entry;
    const start = Date.parse(lastReviewed + "T00:00:00Z");
    const through = start + REGULATORY_REGISTER.policy.reviewWindowDays * day;
    const reviewThrough = Number.isFinite(through) ? new Date(through).toISOString().slice(0, 10) : null;
    const stale = !(now >= start && now < through + day);
    const sources = entry.sources.flatMap(publicLink);
    const packIds = (entry.affectedPacks ?? []).filter(pack => packs.has(pack));
    const completeList = sources.length > 0 && sources.length === entry.sources.length;
    const sourceUnavailable = !completeList || sources.some(source => !source.fetched);
    const verified = entry.verified && !entry.openQuestions?.length && completeList;
    return { id, packIds, instrument, jurisdiction, lastReviewed, reviewThrough, verified, stale, sourceUnavailable, bindingForce, status,
      reviewQuestion: questionForSource(id), withdrawn: entry.taskStatus === "withdrawn", sources };
  });
}
