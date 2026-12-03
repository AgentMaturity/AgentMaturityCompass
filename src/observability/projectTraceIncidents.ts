import { z } from "zod";
import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import { hasProjectTraceGrant } from "../watch/projectTraceGrants.js";
import type { ProjectionScope } from "../watch/traceProjection.js";
import {
  signArtifactBytesAsync,
  verifyArtifactBytesSignature,
  type ArtifactSignature,
} from "../lifecycle/artifactSignature.js";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import {
  ensureContainedDir,
  listContainedDir,
  readContained,
  readContainedOrNull,
  writeContained,
} from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { loadProjectMonitor, metricScope, projectMetricDirectory } from "./projectTraceMetrics.js";
import { projectMonitorHistory } from "./projectTraceMonitor.js";
import { verifyIncidentCaseLink, type CaseLinkInput } from "./projectTraceIncidentLinks.js";

const sha = z.string().regex(/^[a-f0-9]{64}$/),
  label = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const instant = z.number().int().safe().nonnegative();
const hash = (v: unknown) => sha256Hex(canonicalize(v));
const kind = "observability-lane",
  limit = 1024;
const ordinal = (n: number) => String(n).padStart(4, "0") + ".json";
const actions = ["configure", "ack", "silence", "delivered", "delivery-error", "link"] as const;
type Action = (typeof actions)[number];
type Data = {
  sink?: string | null;
  untilMs?: number;
  note?: string;
  deliveryKey?: string;
  payloadSha256?: string;
  sourceEndMs?: number;
  transition?: "breach" | "recovery";
  errorCode?: string;
  link?: ReturnType<typeof verifyIncidentCaseLink>;
};
type RecordState = {
  schema: "amc.project-incident-action/v1";
  workspaceId: string;
  scope: ProjectionScope;
  monitorId: string;
  incident: string | null;
  actor: string;
  at: number;
  sequence: number;
  previous: string | null;
  action: Action;
  data: Data;
};
type OperatorContext = { workspace: string; session: string; scope: ProjectionScope; monitorId: string };
function actor(ctx: OperatorContext) {
  const member = localObservabilityPrincipal(ctx.workspace, ctx.session);
  if (
    !member.roles.includes("OWNER") &&
    (!member.roles.includes("OPERATOR") ||
      !hasProjectTraceGrant(ctx.workspace, { subjectUserId: member.userId, ...metricScope.parse(ctx.scope) }))
  )
    throw Error(
      "This incident requires a workspace owner or an operator with a current agent and project grant."
    );
  return member.userId;
}
const base = (ctx: OperatorContext) =>
  projectMetricDirectory(ctx.workspace, ctx.scope) + "/incidents/" + sha.parse(ctx.monitorId);
function history(ctx: OperatorContext): RecordState[] {
  const dir = base(ctx),
    files = listContainedDir(ctx.workspace, dir)
      .filter((f) => !f.startsWith("."))
      .sort();
  if (files.length > limit) throw Error("Incident action history exceeds its bound.");
  let previous: string | null = null;
  return files.map((f, i) => {
    if (f !== ordinal(i)) throw Error("Incomplete incident action history.");
    const file = parseCanonicalJson(readContained(ctx.workspace, dir + "/" + f, 160 * 1024)) as {
      record: RecordState;
      signature: ArtifactSignature;
    };
    const record = file.record,
      bytes = Buffer.from(canonicalize(record));
    if (
      record.schema !== "amc.project-incident-action/v1" ||
      record.workspaceId !== workspaceIdFromDirectory(ctx.workspace) ||
      canonicalize(record.scope) !== canonicalize(ctx.scope) ||
      record.monitorId !== ctx.monitorId ||
      record.sequence !== i ||
      record.previous !== previous ||
      !actions.includes(record.action) ||
      !verifyArtifactBytesSignature({
        workspace: ctx.workspace,
        artifactKind: kind,
        bytes,
        signature: file.signature,
      })
    )
      throw Error("Incident action verification failed.");
    previous = sha256Hex(bytes);
    return record;
  });
}
async function append(
  ctx: OperatorContext,
  records: RecordState[],
  incident: string | null,
  action: Action,
  data: Data,
  check?: () => void
) {
  if (records.length >= limit) throw Error("Incident action history is full.");
  const by = actor(ctx);
  const record: RecordState = {
    schema: "amc.project-incident-action/v1",
    workspaceId: workspaceIdFromDirectory(ctx.workspace),
    scope: ctx.scope,
    monitorId: ctx.monitorId,
    incident,
    actor: by,
    at: Date.now(),
    sequence: records.length,
    previous: records.length ? hash(records.at(-1)) : null,
    action,
    data,
  };
  const signature = await signArtifactBytesAsync({
    workspace: ctx.workspace,
    artifactKind: kind,
    bytes: Buffer.from(canonicalize(record)),
  });
  if (by !== actor(ctx)) throw Error("Incident actor changed.");
  check?.();
  writeContained(
    ctx.workspace,
    base(ctx) + "/" + ordinal(record.sequence),
    canonicalize({ record, signature }),
    0o600
  );
  return record;
}
function guard(ctx: OperatorContext) {
  metricScope.parse(ctx.scope);
  sha.parse(ctx.monitorId);
  actor(ctx);
  loadProjectMonitor(ctx.workspace, ctx.scope, ctx.monitorId);
}
function locked<T>(ctx: OperatorContext, op: () => Promise<T>) {
  guard(ctx);
  const dir = projectMetricDirectory(ctx.workspace, ctx.scope) + "/history/" + ctx.monitorId;
  return withControlFileLockAsync({
    root: ensureContainedDir(ctx.workspace, dir),
    name: "append",
    operation: async () => {
      actor(ctx);
      return op();
    },
  });
}
function episode(ctx: OperatorContext, endMs: number) {
  const records = projectMonitorHistory(ctx.workspace, ctx.scope, ctx.monitorId);
  const breach = records.find((r) => r.transition === "breach" && r.window.endMs === instant.parse(endMs));
  if (!breach) throw Error("No signed breach at that window end.");
  const recovery = records.find((r) => r.sequence > breach.sequence && r.transition === "recovery") ?? null;
  return { breach, recovery, id: hash(["amc.project-incident/v1", ctx.monitorId, hash(breach)]) };
}
export function projectIncidentStatus(ctx: OperatorContext, endMs: number) {
  guard(ctx);
  const incident = episode(ctx, endMs),
    records = history(ctx);
  const events = records.filter((r) => r.incident === incident.id),
    untilMs = events.filter((r) => r.action === "silence").at(-1)?.data.untilMs ?? null;
  return {
    id: incident.id,
    monitorId: ctx.monitorId,
    breachEndMs: endMs,
    recoveredAt: incident.recovery?.window.endMs ?? null,
    acknowledged: events.some((r) => r.action === "ack"),
    silenced: untilMs !== null && Date.now() < untilMs,
    untilMs,
    sink: records.filter((r) => r.action === "configure").at(-1)?.data.sink ?? null,
    events,
  };
}
/** Follow the exact linked issue through complete, signed receipt-time windows. */
export function projectIncidentRecurrence(ctx: OperatorContext, endMs: number, linkSequence: number, throughMs: number) {
  const status = projectIncidentStatus(ctx, endMs);
  instant.parse(linkSequence);
  const anchor = status.events.find(event => event.sequence === linkSequence && event.action === "link");
  const link = anchor?.data.link;
  if (!anchor || !link?.decision) throw Error("Select a signed decision link for this incident.");
  instant.parse(throughMs);
  if (throughMs <= anchor.at || throughMs > Date.now()) throw Error("End the observation after the decision link and by the present time.");
  const records = projectMonitorHistory(ctx.workspace, ctx.scope, ctx.monitorId)
    .filter(record => record.window.startMs < throughMs && record.window.endMs > anchor.at);
  let cursor = anchor.at;
  const gaps: Array<{ startMs: number; endMs: number }> = [];
  const windows = records.map(record => {
    const window = record.window;
    const startMs = Math.max(anchor.at, window.startMs);
    const endMs = Math.min(throughMs, window.endMs);
    if (cursor < startMs) gaps.push({ startMs: cursor, endMs: startMs });
    cursor = endMs;
    const issue = window.issues.find(i => i.fingerprint === link.fingerprint);
    const canExclude = window.definition.operation === "error_rate" && window.overall.status === "measured"
      && window.overall.unknown === 0;
    let observedErrorSpans: number | null = null;
    let minimumObserved = 0;
    if (!issue || issue.lastReceivedMs < startMs || (issue.count === 1 && issue.lastReceivedMs >= endMs)) {
      if (canExclude) observedErrorSpans = 0;
    } else if (issue.lastReceivedMs < endMs) {
      minimumObserved = startMs === window.startMs || issue.count === 1 ? issue.count : 1;
      if (minimumObserved === issue.count && canExclude) observedErrorSpans = issue.count;
    }
    return { startMs, endMs, windowStartMs: window.startMs, windowEndMs: window.endMs, sequence: record.sequence,
      state: minimumObserved > 0 ? "observed" as const : observedErrorSpans === 0 ? "absent" as const : "unknown" as const,
      observedErrorSpans, minimumObserved, sampleStatus: window.overall.status,
      recordSha256: hash(record), evidenceSha256: window.evidenceSha256 };
  });
  if (cursor < throughMs) gaps.push({ startMs: cursor, endMs: throughMs });
  const state = windows.some(w => w.state === "observed") ? "observed"
    : gaps.length || windows.some(w => w.state === "unknown") ? "unknown" : "absent";
  actor(ctx);
  return { schema: "amc.incident-recurrence/v1", scope: ctx.scope, monitorId: ctx.monitorId, incident: status.id,
    fingerprint: link.fingerprint, decisionPacketSha256: link.decision.packetSha256, linkSha256: hash(anchor),
    fromMs: anchor.at, throughMs, state, gaps, windows };
}
export function configureIncidentSink(ctx: OperatorContext, sink: string | null) {
  return locked(ctx, async () => {
    if (sink !== null) label.parse(sink);
    const records = history(ctx),
      previous = records.filter((r) => r.action === "configure").at(-1);
    if (previous?.data.sink === sink) return previous;
    return append(ctx, records, null, "configure", { sink });
  });
}
export function flagProjectIncident(
  ctx: OperatorContext,
  endMs: number,
  action: "ack" | "silence",
  note: string,
  untilMs?: number
) {
  return locked(ctx, async () => {
    z.enum(["ack", "silence"]).parse(action);
    const inc = episode(ctx, endMs);
    if (inc.recovery) throw Error("This incident already recovered.");
    if (action === "silence") {
      instant.parse(untilMs);
      if (untilMs! <= Date.now() || untilMs! > Date.now() + 30 * 86400000)
        throw Error("Silence must expire within the next 30 days.");
    }
    const data = {
      note: z.string().trim().min(1).max(512).parse(note),
      ...(action === "silence" ? { untilMs } : {}),
    };
    const records = history(ctx),
      existing = records.filter((r) => r.incident === inc.id && r.action === action).at(-1);
    if (existing && (action === "ack" || hash(existing.data) === hash(data))) return existing;
    return append(ctx, records, inc.id, action, data);
  });
}
export function deliverProjectIncident(
  ctx: OperatorContext,
  endMs: number,
  transition: "breach" | "recovery"
) {
  return locked(ctx, async () => {
    z.enum(["breach", "recovery"]).parse(transition);
    const inc = episode(ctx, endMs),
      records = history(ctx),
      source = transition === "breach" ? inc.breach : inc.recovery;
    if (!source) throw Error("No verified recovery window.");
    const sink = records.filter((r) => r.action === "configure").at(-1)?.data.sink;
    if (!sink) throw Error("Local delivery has no configured destination.");
    const deliveryKey = hash(["local-project-incident/v1", inc.id, sink, hash(source)]);
    const prior = records.filter((r) => r.data.deliveryKey === deliveryKey).at(-1);
    const payload = {
      schema: "amc.local-incident-notice/v1",
      incident: inc.id,
      monitor: ctx.monitorId,
      metric: source.metricId,
      workspaceId: workspaceIdFromDirectory(ctx.workspace),
      scope: ctx.scope,
      transition,
      window: { startMs: source.window.startMs, endMs: source.window.endMs },
      evidenceSha256: source.window.evidenceSha256,
      recordSha256: hash(source),
      deliveryKey,
    };
    const bytes = Buffer.from(canonicalize(payload)),
      payloadSha256 = sha256Hex(bytes);
    const dest =
      projectMetricDirectory(ctx.workspace, ctx.scope) +
      "/outbox/" +
      label.parse(sink) +
      "/" +
      deliveryKey +
      ".json";
    if (prior?.action === "delivered") {
      if (!readContained(ctx.workspace, dest, 32768).equals(bytes))
        throw Error("Delivered local notice no longer matches its signed receipt.");
      return { state: "delivered", recorded: false, receipt: prior };
    }
    const silence = records.filter((r) => r.incident === inc.id && r.action === "silence").at(-1);
    if ((silence?.data.untilMs ?? 0) > Date.now())
      return { state: "silenced", recorded: false, untilMs: silence!.data.untilMs };
    if (records.length >= limit) throw Error("Incident action history is full.");
    const data = { sink, deliveryKey, payloadSha256, transition, sourceEndMs: source.window.endMs };
    let code: string | null = null;
    try {
      const existing = readContainedOrNull(ctx.workspace, dest, 32768);
      if (existing && !existing.equals(bytes)) code = "destination-content-conflict";
      else if (!existing) {
        actor(ctx);
        writeContained(ctx.workspace, dest, bytes, 0o600);
      }
    } catch {
      code = "local-destination-unavailable";
    }
    if (code) {
      if (prior?.action === "delivery-error" && prior.data.errorCode === code)
        return { state: "error", recorded: false, receipt: prior };
      return {
        state: "error",
        recorded: true,
        receipt: await append(ctx, records, inc.id, "delivery-error", { ...data, errorCode: code }),
      };
    }
    return {
      state: "delivered",
      recorded: true,
      receipt: await append(ctx, records, inc.id, "delivered", data),
    };
  });
}
export function linkIncidentCase(ctx: OperatorContext, endMs: number, input: CaseLinkInput) {
  return locked(ctx, async () => {
    const inc = episode(ctx, endMs),
      check = () => verifyIncidentCaseLink(ctx.workspace, ctx.session, ctx.scope, inc.breach.window, input);
    const data = { link: check() },
      records = history(ctx),
      prior = records.find(
        (r) => r.incident === inc.id && r.action === "link" && hash(r.data) === hash(data)
      );
    return (
      prior ??
      append(ctx, records, inc.id, "link", data, () => {
        if (hash(check()) !== hash(data.link)) throw Error("Incident link evidence changed.");
      })
    );
  });
}
