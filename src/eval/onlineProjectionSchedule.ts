import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  calendarScheduleSchema,
  nextCalendarOccurrence,
} from "../autonomy/scheduleCalendar.js";
import {
  signArtifactBytesAsync,
  verifyArtifactBytesSignature,
  type ArtifactSignature,
} from "../lifecycle/artifactSignature.js";
import {
  readContainedOrNull,
  writeContained,
} from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { onlineStateIds, onlineStatePath, withOnlineStateLock } from "./onlineStateFiles.js";
import { TRACE_PROJECTION_POLICY_SHA256 } from "../watch/traceProjection.js";
import { evaluatorDefinition } from "./projectionEvaluator.js";
import {
  advanceOnlineJob,
  authorizePopulation,
  findOnlineScheduleChild,
  onlineTaskSpec,
  prepareOnlineJob,
} from "./onlineProjectionEval.js";

const day = 86400000;
const scheduleSpec = z
  .strictObject({
    schema: z.literal("amc.online-evaluation.schedule/v1"),
    firstWindow: onlineTaskSpec,
    calendar: calendarScheduleSchema.optional(),
    graceMs: z
      .number()
      .int()
      .min(0)
      .max(7 * day),
    maxWindows: z.number().int().min(1).max(1000),
    batch: z.number().int().min(1).max(100).default(25),
    maxAttempts: z.number().int().min(1).max(10).default(3),
    retryDelayMs: z.number().int().min(1000).max(day).default(30000),
  })
  .superRefine((spec, ctx) => {
    const first = spec.firstWindow;
    const width = first.query.untilMs - first.query.fromMs;
    if (
      width < 1000 ||
      width > 31 * day ||
      first.mode !== "window" ||
      first.receiptBeforeMs !== undefined
    )
      ctx.addIssue({
        code: "custom",
        message:
          "First window must be a window-mode interval of one second to 31 days; the schedule owns the receipt cutoff.",
      });
    if (
      spec.calendar &&
      (spec.calendar.kind === "at" ||
        nextCalendarOccurrence(spec.calendar, first.query.fromMs - 1) !==
          first.query.untilMs)
    )
      ctx.addIssue({
        code: "custom",
        message:
          "First end must be the next daily or weekly calendar occurrence.",
      });
    if (
      first.query.untilMs +
        Math.max(width, 8 * day) * spec.maxWindows +
        spec.graceMs >
      8.64e15
    )
      ctx.addIssue({
        code: "custom",
        message: "Schedule exceeds the supported clock range.",
      });
  });
type Spec = z.infer<typeof scheduleSpec>;
type JobReport = Awaited<ReturnType<typeof advanceOnlineJob>>;
type Receipt = Pick<
  JobReport,
  | "id"
  | "populationDigest"
  | "eligible"
  | "sampled"
  | "scored"
  | "processed"
  | "passed"
  | "failed"
  | "refused"
  | "unavailable"
  | "invalid"
  | "omittedByCap"
  | "providerCostUsd"
> & {
  fromMs: number;
  untilMs: number;
  receiptBeforeMs: number;
};
type State = {
  schema: "amc.online-evaluation.schedule-state/v1";
  id: string;
  workspaceId: string;
  owner: string;
  spec: Spec;
  evaluatorDigest: string;
  policyDigest: string;
  state: "running" | "paused" | "cancelled" | "complete" | "retry-exhausted";
  fromMs: number;
  untilMs: number;
  activeJob: string | null;
  receipts: Receipt[];
  consecutiveErrors: number;
  lastErrorAt: number | null;
  lastErrorCode:
    | "selection-limit"
    | "window-unavailable"
    | "child-id-mismatch"
    | null;
  retryAt: number | null;
};
const kind = "observability-lane";
const hash = (v: unknown) => sha256Hex(canonicalize(v));
const idOf = (
  s: Pick<
    State,
    "workspaceId" | "owner" | "spec" | "evaluatorDigest" | "policyDigest"
  >
) =>
  hash([
    "amc.online-evaluation.schedule/v1",
    s.workspaceId,
    s.owner,
    s.spec,
    s.evaluatorDigest,
    s.policyDigest,
  ]);
function load(workspace: string, id: string) {
  const bytes = readContainedOrNull(workspace, onlineStatePath("schedule", id), 1024 * 1024);
  if (!bytes) return null;
  const { state, signature } = parseCanonicalJson(bytes) as {
    state: State;
    signature: ArtifactSignature;
  };
  if (
    state.schema !== "amc.online-evaluation.schedule-state/v1" ||
    state.workspaceId !== workspaceIdFromDirectory(workspace) ||
    state.id !== id ||
    idOf(state) !== id ||
    !verifyArtifactBytesSignature({
      workspace,
      artifactKind: kind,
      bytes: Buffer.from(canonicalize(state)),
      signature,
    })
  )
    throw Error("Schedule failed verification.");
  return state;
}
function access(workspace: string, session: string, s: State, creator = false) {
  const actor = authorizePopulation(workspace, session, s.spec.firstWindow);
  if (actor.userId !== s.owner && (creator || !actor.roles.includes("OWNER")))
    throw Error("Schedule unavailable to this operator.");
}
function existing(
  workspace: string,
  session: string,
  id: string,
  creator = false
) {
  const s = load(workspace, id);
  if (!s) throw Error("Schedule unavailable to this operator.");
  access(workspace, session, s, creator);
  return s;
}
async function save(workspace: string, session: string, s: State) {
  const bytes = Buffer.from(canonicalize(s));
  const signature = await signArtifactBytesAsync({
    workspace,
    artifactKind: kind,
    bytes,
  });
  access(workspace, session, s);
  writeContained(
    workspace,
    onlineStatePath("schedule", s.id),
    canonicalize({ state: s, signature }),
    0o600
  );
}
function report(s: State) {
  return {
    ...s,
    watermarkMs: s.receipts.at(-1)?.untilMs ?? null,
    nextDueMs:
      s.state === "running"
        ? Math.max(s.untilMs + s.spec.graceMs, s.retryAt ?? 0)
        : null,
    providerCostUsd: 0,
  };
}
/** All schedules of online tests, for the list of an owner of this workspace. One that does not verify stands there without its facts. */
export function listOnlineSchedules(workspace: string) {
  return onlineStateIds(workspace, "schedule").map((id) => {
    try {
      const s = load(workspace, id);
      return s && { id, state: s.state, nextMs: report(s).nextDueMs, lastMs: report(s).watermarkMs };
    } catch {
      return { id, state: null, nextMs: null, lastMs: null };
    }
  }).filter((row) => row !== null);
}

export function onlineScheduleStatus(
  workspace: string,
  session: string,
  id: string
) {
  return report(existing(workspace, session, id));
}
export async function prepareOnlineSchedule(
  workspace: string,
  session: string,
  raw: unknown,
  preview = false
) {
  const spec = scheduleSpec.parse(raw);
  const owner = authorizePopulation(
    workspace,
    session,
    spec.firstWindow
  ).userId;
  const pins = {
    workspaceId: workspaceIdFromDirectory(workspace),
    owner,
    spec,
    evaluatorDigest: evaluatorDefinition(spec.firstWindow.evaluator).digest,
    policyDigest: TRACE_PROJECTION_POLICY_SHA256,
  };
  const s: State = {
    ...pins,
    id: idOf(pins),
    schema: "amc.online-evaluation.schedule-state/v1",
    state: "running",
    fromMs: spec.firstWindow.query.fromMs,
    untilMs: spec.firstWindow.query.untilMs,
    activeJob: null,
    receipts: [],
    consecutiveErrors: 0,
    lastErrorAt: null,
    lastErrorCode: null,
    retryAt: null,
  };
  if (preview) {
    const job = await prepareOnlineJob(workspace, session, windowSpec(s), true);
    return {
      ...report(s),
      windowPreview: {
        capturedMs: job.capturedMs,
        eligible: job.eligible,
        sampled: job.sampled,
        omittedByCap: job.omittedByCap,
        populationDigest: job.populationDigest,
        graceElapsed: Date.now() >= s.untilMs + spec.graceMs,
      },
    };
  }
  return withOnlineStateLock(workspace, "schedule", s.id, async () => {
    const prior = load(workspace, s.id);
    if (prior) {
      access(workspace, session, prior);
      return report(prior);
    }
    await save(workspace, session, s);
    return report(s);
  });
}
export async function changeOnlineSchedule(
  workspace: string,
  session: string,
  id: string,
  action: "pause" | "resume" | "cancel"
) {
  z.enum(["pause", "resume", "cancel"]).parse(action);
  existing(workspace, session, id, action === "resume");
  return withOnlineStateLock(workspace, "schedule", id, async () => {
    const s = existing(workspace, session, id, action === "resume");
    if (s.state === "complete" || s.state === "cancelled") return report(s);
    if (action === "resume" && s.state === "running") return report(s);
    if (action === "pause" && s.state === "paused") return report(s);
    // A worker can publish its child and exit before recording the id in this schedule.
    s.activeJob ??= findOnlineScheduleChild(
      workspace,
      session,
      s.owner,
      windowSpec(s)
    );
    if (s.activeJob) {
      const child = await advanceOnlineJob(
        workspace,
        session,
        s.activeJob,
        action,
        s.spec.batch,
        s.id
      );
      if (child.state === "complete" && finishWindow(s, child)) {
        await save(workspace, session, s);
        return report(s);
      }
    }
    s.state =
      action === "pause"
        ? "paused"
        : action === "resume"
        ? "running"
        : "cancelled";
    if (action === "resume") {
      s.consecutiveErrors = 0;
      s.retryAt = null;
    }
    await save(workspace, session, s);
    return report(s);
  });
}
function windowSpec(s: State) {
  const first = s.spec.firstWindow;
  return {
    ...first,
    runKey: hash(["online-schedule-window/v1", s.id, s.fromMs, s.untilMs]),
    query: { ...first.query, fromMs: s.fromMs, untilMs: s.untilMs },
    receiptBeforeMs: s.untilMs + s.spec.graceMs,
  };
}
function finishWindow(s: State, job: JobReport) {
  const {
    id,
    populationDigest,
    eligible,
    sampled,
    scored,
    processed,
    passed,
    failed,
    refused,
    unavailable,
    invalid,
    omittedByCap,
    providerCostUsd,
  } = job;
  s.receipts.push({
    id,
    populationDigest,
    eligible,
    sampled,
    scored,
    processed,
    passed,
    failed,
    refused,
    unavailable,
    invalid,
    omittedByCap,
    providerCostUsd,
    fromMs: s.fromMs,
    untilMs: s.untilMs,
    receiptBeforeMs: s.untilMs + s.spec.graceMs,
  });
  s.activeJob = null;
  if (s.receipts.length >= s.spec.maxWindows) {
    s.state = "complete";
    return true;
  }
  const next = s.spec.calendar
    ? nextCalendarOccurrence(s.spec.calendar, s.untilMs)
    : s.untilMs +
      (s.spec.firstWindow.query.untilMs - s.spec.firstWindow.query.fromMs);
  if (next === null) {
    s.state = "complete";
    return true;
  }
  s.fromMs = s.untilMs;
  s.untilMs = next;
  return false;
}
/** One locked tick performs at most one bounded child batch. A crash before the cursor save reopens that same child. */
export async function tickOnlineSchedule(
  workspace: string,
  session: string,
  id: string
) {
  existing(workspace, session, id, true);
  return withOnlineStateLock(workspace, "schedule", id, async () => {
    const s = existing(workspace, session, id, true);
    if (
      s.state !== "running" ||
      Date.now() < Math.max(s.untilMs + s.spec.graceMs, s.retryAt ?? 0)
    )
      return report(s);
    if (
      s.evaluatorDigest !==
        evaluatorDefinition(s.spec.firstWindow.evaluator).digest ||
      s.policyDigest !== TRACE_PROJECTION_POLICY_SHA256
    )
      throw Error("Pinned schedule evaluator or projection policy changed.");
    let job: JobReport;
    try {
      job = await prepareOnlineJob(
        workspace,
        session,
        windowSpec(s),
        false,
        s.id
      );
      if (s.activeJob && s.activeJob !== job.id)
        throw Error("Schedule child identity changed.");
      s.activeJob = job.id;
      if (job.state === "ready")
        job = await advanceOnlineJob(
          workspace,
          session,
          job.id,
          "run",
          s.spec.batch,
          s.id
        );
    } catch (error) {
      access(workspace, session, s, true);
      s.consecutiveErrors++;
      const message = error instanceof Error ? error.message : "";
      s.lastErrorCode =
        message.includes("scan limit") || message.includes("eligible spans")
          ? "selection-limit"
          : message === "Schedule child identity changed."
          ? "child-id-mismatch"
          : "window-unavailable";
      s.lastErrorAt = Date.now();
      s.retryAt = s.lastErrorAt + s.spec.retryDelayMs;
      if (s.consecutiveErrors >= s.spec.maxAttempts)
        s.state = "retry-exhausted";
      await save(workspace, session, s);
      return report(s);
    }
    s.consecutiveErrors = 0;
    s.retryAt = null;
    if (job.state === "complete") finishWindow(s, job);
    else if (job.state === "paused" || job.state === "cancelled")
      s.state = job.state;
    await save(workspace, session, s);
    return report(s);
  });
}
/** An explicit foreground worker; no credential, background daemon or external endpoint is persisted. */
export async function startOnlineSchedule(
  workspace: string,
  session: string,
  id: string,
  options: { maxTicks?: number; pollMs?: number; signal?: AbortSignal } = {}
) {
  const maxTicks = z
    .number()
    .int()
    .min(1)
    .max(3600)
    .parse(options.maxTicks ?? 120);
  const pollMs = z
    .number()
    .int()
    .min(100)
    .max(60000)
    .parse(options.pollMs ?? 1000);
  let last = report(existing(workspace, session, id, true)),
    ticks = 0;
  while (
    ticks < maxTicks &&
    !options.signal?.aborted &&
    last.state === "running"
  ) {
    last = await tickOnlineSchedule(workspace, session, id);
    ticks++;
    if (
      ticks >= maxTicks ||
      last.state !== "running" ||
      options.signal?.aborted
    )
      break;
    try {
      await delay(pollMs, undefined, { signal: options.signal });
    } catch (error) {
      if (!options.signal?.aborted) throw error;
    }
  }
  return {
    schedule: last,
    ticks,
    stopped: options.signal?.aborted
      ? "interrupted"
      : last.state === "running"
      ? "tick-budget"
      : last.state,
  };
}
