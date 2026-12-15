import { z } from "zod";
import { captureRunHashAuthority } from "../../ledger/runHashSignature.js";
import { resolve } from "node:path";
import { sha256Hex } from "../../utils/hash.js";
import { workspaceIdFromDirectory } from "../../workspaces/workspaceId.js";
import {
  captureWorkspaceRecordPredecessor, prepareWorkspaceRecordAsync, readTrustedWorkspaceRecords,
  withWorkspaceRecordPublicationLock, type RecordEnvelope
} from "../../storage/workspaceRecordStore.js";
import { isEgressRefusal } from "../../residency/checkEgress.js";
import { RegulatoryMonitor, type RegulatoryFeed, type RegulatoryChange } from "../regulatoryAutomation.js";
import { sourceCatalog } from "./feeds.js";

const location = { area: ["compliance"], kind: "regulatory-watch", idField: "id" };
const catalog = sourceCatalog();
const noticeLimit = 60;
const seenLimit = 500;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const severity = z.enum(["low", "medium", "high", "critical"]);
const date = z.number().int().nonnegative();
const notice = z.object({
  id: digest, feedId: z.string(), framework: z.string(), contentHash: digest,
  title: z.string().max(500), source: z.string().max(4096), observedAt: date, severity,
  effectiveDate: z.number().int().nullable(), publishedDate: z.number().int().nullable(), humanReviewed: z.literal(false)
}).strict();

const observation = z.object({
  feedId: z.string(), urlHash: digest, checkedAt: date, lastSuccessfulAt: date.nullable(),
  status: z.enum(["baseline", "changed", "unchanged", "error"]),
  contentHash: digest.nullable(), seen: z.array(digest).max(seenLimit), matches: z.number().int().nonnegative()
}).strict();
const history = z.object({
  id: z.literal("watch"), format: z.literal("amc.regulatory-watch.v1"), workspaceId: z.string(),
  checkedAt: date, observations: z.array(observation), changes: z.array(notice).max(noticeLimit), truncated: z.boolean()
});
type History = z.infer<typeof history>;
type Observation = z.infer<typeof observation>;
type Notice = z.infer<typeof notice>;

export class WatchError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const damaged = () => new WatchError(409, "The signed source history could not be verified. Restore a trusted copy before checking again.");
const selection = z.object({
  framework: z.string().refine(v => catalog.some(f => f.framework === v)).optional(), severity: severity.optional()
}).strict();

function select(input: unknown, writing: boolean) {
  const result = selection.safeParse(input);
  if (!result.success || (writing && result.data.severity)) throw new WatchError(400, "Choose a listed framework and a valid review filter.");
  const { framework, severity: level } = result.data;
  const feeds = catalog.filter(f => !framework || f.framework === framework);
  const live = feeds.filter(f => f.contract === "live" && f.enabled && f.official);
  return { feeds, live, level };
}

function stored(workspace: string) {
  try {
    const prior = captureWorkspaceRecordPredecessor(workspace, location, "watch");
    const { records, findings } = readTrustedWorkspaceRecords<RecordEnvelope>(workspace, location, { requireEmptyHistoryProof: true });
    if (findings.length || records.length > 1) throw damaged();
    const current = records[0];
    if (!current) {
      if (prior.target !== null) throw damaged();
      return { prior, value: null, hash: null };
    }
    const value = history.parse(current);
    if (value.workspaceId !== workspaceIdFromDirectory(workspace) || !prior.target || prior.head !== current.record_hash ||
        current.signature === "unsigned" || !current.signature) throw damaged();
    return { prior, value, hash: current.record_hash };
  } catch { throw damaged(); }
}

function existing(record: History | null, feed: RegulatoryFeed) {
  return record?.observations.find(o => o.feedId === feed.id && o.urlHash === sha256Hex(feed.url));
}

function due(feed: RegulatoryFeed, previous?: Observation) {
  if (!previous) return 0;
  return previous.checkedAt + (previous.status === "error" ? 15 * 60_000 : feed.pollIntervalMs);
}

function view(filter: ReturnType<typeof select>, value: History | null, hash: string | null,
  attempted: string[] = [], additions: Notice[] = []) {
  const { feeds, live, level } = filter;
  const observations = feeds.map(feed => {
    const monitored = live.includes(feed);
    const prior = monitored ? existing(value, feed) : undefined;
    return { feedId: feed.id, name: feed.name, framework: feed.framework, url: feed.url,
      status: prior?.status ?? (monitored ? "unobserved" : "manual-only"), matches: prior?.matches ?? 0,
      checkedAt: prior?.checkedAt ?? null, lastSuccessfulAt: prior?.lastSuccessfulAt ?? null,
      contentHash: prior?.contentHash ?? null, nextCheckAt: monitored ? due(feed, prior) : null };
  });
  const failedCount = observations.filter(o => o.status === "error").length;
  const baseline = observations.filter(o => o.status === "baseline").length;
  const pending = observations.filter(o => o.status === "unobserved").length;
  const changes = (value?.changes ?? []).filter(change =>
    live.some(f => f.id === change.feedId && existing(value, f)) && (!level || level === change.severity));
  const state = !live.length ? "manual-only" : pending === live.length ? "unobserved" :
    failedCount === live.length ? "unavailable" : failedCount || pending ? "partial" :
    baseline === live.length ? "baseline" : baseline ? "mixed" : "compared";
  const results = observations.filter(o => attempted.includes(o.feedId)).map(o => ({
    feedId: o.feedId, timestamp: o.checkedAt, status: o.status === "baseline" ? "new_content" : o.status,
    changes: additions.filter(change => change.feedId === o.feedId)
  }));
  const last = Math.max(0, ...observations.map(o => o.checkedAt ?? 0));
  return { state, historyHash: hash, checkedAt: last ? new Date(last).toISOString() : null,
    dueCount: observations.filter(o => o.nextCheckAt !== null && o.nextCheckAt <= Date.now()).length,
    liveCount: live.length, manualCount: feeds.length - live.length, attempted: attempted.length, failedCount,
    newCount: additions.length, count: changes.length, truncated: value?.truncated ?? false,
    observations, results, changes, reviewRequired: true };
}

export function readSourceHistory(workspace: string, input: unknown = {}) {
  const filter = select(input, false);
  if (!filter.live.length) return view(filter, null, null);
  const { value, hash } = withWorkspaceRecordPublicationLock(workspace, location, () => stored(workspace));
  return view(filter, value, hash);
}

function toNotice(feed: RegulatoryFeed, entry: RegulatoryChange, observedAt: number): Notice {
  return { id: sha256Hex(feed.id + "/" + entry.contentHash), feedId: feed.id, framework: feed.framework,
    title: entry.title, source: entry.source, severity: entry.severity, humanReviewed: false, observedAt,
    effectiveDate: entry.effectiveDateEstimated ? null : entry.effectiveDate,
    publishedDate: entry.publishedDateEstimated ? null : entry.publishedDate, contentHash: entry.contentHash };
}

function compare(feed: RegulatoryFeed, prior: Observation | undefined, checkedAt: number,
  snapshot: Awaited<ReturnType<RegulatoryMonitor["readFeedSnapshot"]>> | null): { observed: Observation; fresh: Notice[] } {
  const base = { feedId: feed.id, urlHash: sha256Hex(feed.url), checkedAt };
  if (!snapshot) {
    return { fresh: [], observed: { ...base, status: "error", matches: prior?.matches ?? 0, seen: prior?.seen ?? [],
      contentHash: prior?.contentHash ?? null, lastSuccessfulAt: prior?.lastSuccessfulAt ?? null } };
  }
  const entries = new Map(snapshot.entries.map(item => [item.contentHash, item]));
  const seen = new Set(prior?.seen);
  const fresh = prior?.contentHash ? [...entries.values()].filter(entry => !seen.has(entry.contentHash))
    .map(entry => toNotice(feed, entry, checkedAt)) : [];
  return { fresh, observed: { ...base, matches: entries.size, contentHash: snapshot.hash, lastSuccessfulAt: checkedAt,
    status: !prior?.contentHash ? "baseline" : prior.contentHash === snapshot.hash ? "unchanged" : "changed",
    seen: [...new Set([...entries.keys(), ...seen])].slice(0, seenLimit) } };
}

const pending = new Set<string>();
export async function checkSources(workspace: string, input: unknown = {}, revalidate?: () => boolean) {
  const root = resolve(workspace);
  const filter = select(input, true);
  const guard = () => {
    if (revalidate?.() === false) throw new WatchError(403, "Permission to check sources changed.");
  };
  guard();
  if (!filter.live.length) return view(filter, null, null);
  if (pending.has(root)) throw new WatchError(409, "A source check is already in progress in this workspace.");
  pending.add(root);
  try {
    const { prior, value, hash } = withWorkspaceRecordPublicationLock(root, location, () => stored(root));
    const now = Date.now();
    const feeds = filter.live.filter(feed => due(feed, existing(value, feed)) <= now);
    if (!feeds.length) return view(filter, value, hash);

    const authority = captureRunHashAuthority(root, false);
    const beforePublish = () => { guard(); authority(); };
    const monitor = new RegulatoryMonitor({ workspace: root, feeds: [], autoAnalyze: false });
    const outcomes = await Promise.allSettled(feeds.map(async feed => {
      guard();
      try { return await monitor.readFeedSnapshot(feed); }
      catch (e) {
        if (isEgressRefusal(e)) throw new WatchError(403, "The workspace blocked this source check. No comparison was saved.");
        return null;
      }
    }));
    const snapshots = outcomes.map(result => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
    beforePublish();
    const checkedAt = Date.now();
    const checked = feeds.map((feed, i) => compare(feed, existing(value, feed), checkedAt, snapshots[i]!));
    const attempted = feeds.map(f => f.id);
    const additions = checked.flatMap(c => c.fresh);
    const recent = [...new Map([...additions, ...(value?.changes ?? [])].map(change => [change.id, change])).values()];
    const previous = value?.observations.filter(row => !attempted.includes(row.feedId)) ?? [];
    const body = history.parse({
      id: "watch", format: "amc.regulatory-watch.v1", workspaceId: workspaceIdFromDirectory(root), checkedAt,
      observations: [...previous, ...checked.map(c => c.observed)], changes: recent.slice(0, noticeLimit),
      truncated: value?.truncated || recent.length > noticeLimit
    });
    const publication = await prepareWorkspaceRecordAsync(root, location, body.id, body, checkedAt, prior, { beforePublish });
    return withWorkspaceRecordPublicationLock(root, location, () => {
      if (stored(root).hash !== hash) throw damaged();
      const record = publication.publish();
      const confirmed = stored(root);
      if (confirmed.hash !== record.record_hash) throw damaged();
      return view(filter, confirmed.value, confirmed.hash, attempted, additions);
    });
  } catch (error) {
    if (error instanceof WatchError) throw error;
    throw new WatchError(409, "Could not save a signed comparison. Check the workspace, signing access and history, then try again.");
  } finally {
    pending.delete(root);
  }
}
