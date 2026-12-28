/**
 * The plans that ask an AI at set times, as an owner sees and signs them on the page Schedules (docs/HELPERS.md). The signed
 * file and its clock are src/autonomy/scheduleStore.ts, the runs are src/studio/nativeWorkflow.ts. Nothing here starts a run.
 */
import { randomBytes } from "node:crypto";
import YAML from "yaml";
import { z } from "zod";
import { wallInstant } from "../autonomy/scheduleCalendar.js";
import { manageScheduleAsync, MAX_CONSECUTIVE_FAILURES, MOST_PLAN_STEPS, parseScheduleDefinition, scheduleStatus, TIMES_CHANGED, type Schedule } from "../autonomy/scheduleStore.js";
import { CHAT_MAX_TOKENS, chatMaxTokens } from "../llm/chatOutputLimit.js";
import { getMode } from "../mode/mode.js";
import { NATIVE_TASK_MAX_TEXT_BYTES } from "../utils/nativeTaskText.js";
import { changedMeanwhile, StepRefusal } from "./localOwner.js";
import { completed, plan } from "./nativeWorkflow.js";
import { planLimit, planMonth, planRefusal } from "./planAdmission.js";
import { assertQueueText, queueTerminal, taskQueue, type QueueHead } from "./taskQueueStore.js";

const DAY = 86_400_000, HOUR = 3_600_000;
/** AMC can sleep at the time of a single question. For so long it still asks later. */
const ONCE_WAITS = 7 * DAY;
export const MOST_RUNS = 32;
/** One step is one request. An AI that lists a folder and opens some files needs about ten. */
export const USUAL_PLAN_STEPS = 24;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/), time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const weekday = z.number().int().min(0).max(6);
/** What the form sends. `digest` is the signed file that the person saw; without `id` it is a new plan. */
export const planBody = z.strictObject({
  digest: z.string().max(64), id: z.string().max(128).optional(), agentId: z.string().max(128), question: z.string().max(NATIVE_TASK_MAX_TEXT_BYTES * 2),
  provider: z.string().max(64), model: z.string().max(200).nullable(), maxTokens: z.number().nullable(), timeZone: z.string().max(128),
  when: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("once"), day, time }),
    z.strictObject({ kind: z.literal("days"), days: z.array(weekday).min(1).max(7), time }),
    z.strictObject({ kind: z.literal("hours"), hours: z.number().int().min(1).max(24) })
  ]),
  /** The last day and how many times. A single question needs neither. */
  until: day.nullable(), times: z.number().nullable(), password: z.string().max(1024),
  /** The tick of an owner: the plan may read the files of this folder. Without it the plan opens none. */
  readsFolder: z.literal(true).optional(), maxSteps: z.number().nullable().optional()
});
export type PlanInput = z.infer<typeof planBody>;

type PlanWhen = { readonly kind: "once"; readonly at: number } | { readonly kind: "days"; readonly days: readonly number[]; readonly hour: number; readonly minute: number }
  | { readonly kind: "every"; readonly ms: number };
interface PlanRun { readonly taskId: string | null; readonly at: number; readonly result: "asking" | "answered" | "stopped" | "failed" }
export interface PlanCard {
  readonly id: string; readonly question: string; readonly agentId: string; readonly ownerUserId: string; readonly provider: string; readonly model: string | null;
  readonly when: PlanWhen; readonly timeZone: string | null; readonly until: number; readonly times: number; readonly maxTokens: number;
  /** What an owner signed when the plan reads the files of this folder: the list of tools of that day, and the most steps of one answer. Null when it opens no file. */
  readonly reads: { readonly toolsDigest: string; readonly maxSteps: number } | null;
  readonly state: "on" | "paused" | "asking" | "over" | "failed" | "look";
  /** The next time, or null. `why` says what stops it now, though the plan is on. */
  readonly next: number | null; readonly why: string | null;
  /** The runs of the plan as it is signed now, the last one first. Null when their signed record does not read. */
  readonly runs: readonly PlanRun[] | null;
  /** False for a plan from the terminal that this form cannot show. */
  readonly editable: boolean;
  readonly signed: string; readonly fingerprint: string;
}

const refuse = (code: string, message: string): never => { throw new StepRefusal(400, code, message); };
const conflict = (code: string, message: string): never => { throw new StepRefusal(409, code, message); };

function whenOf({ calendar, everyMs }: Schedule): PlanWhen {
  if (!calendar) return { kind: "every", ms: everyMs! };
  if (calendar.kind === "at") return { kind: "once", at: Date.parse(calendar.at) };
  const { hour, minute } = calendar;
  return { kind: "days", days: calendar.kind === "daily" ? [0, 1, 2, 3, 4, 5, 6] : calendar.kind === "weekly" ? [calendar.weekday] : calendar.weekdays, hour, minute };
}

const runOf = (head: QueueHead, mine: boolean): PlanRun => ({ taskId: mine ? head.taskId : null, at: head.createdTs,
  result: !queueTerminal(head.state) ? "asking" : completed(head) ? "answered" : head.state === "CANCELLED" ? "stopped" : "failed" });

/** Every plan that Studio itself runs by the clock, for the owner who looks at it. */
export function readPlans(workspace: string, ownerUserId: string, unfenced: boolean, now = Date.now()): { digest: string; plans: PlanCard[] } {
  const status = scheduleStatus(workspace, now), store = taskQueue(workspace), stops = new Map<string, string | null>();
  /** Several plans share an agent and an AI, and a look at the limits reads many rows. */
  const once = (key: string, look: () => string | null): string | null => {
    if (!stops.has(key)) stops.set(key, look());
    return stops.get(key)!;
  };
  return { digest: status.configDigest, plans: status.schedules.filter(row => row.dispatch?.kind === "timer").map(row => {
    const { nextDueTs, inFlightSince, consecutiveFailures, timesChanged, lastClaimedTs, claimId, lastOutcome, consecutiveExhausted, clockRangeExceeded, due, ...schedule } = row;
    const { d, definition, history } = plan(schedule), when = whenOf(schedule), mine = d.ownerUserId === ownerUserId;
    let runs: PlanRun[] | null = null;
    try { runs = history(store).map(head => runOf(head, mine)).reverse(); } catch { /* A record that does not read is said, never guessed. */ }
    const lastThree = runs?.slice(0, MAX_CONSECUTIVE_FAILURES) ?? [];
    const failed = consecutiveFailures >= MAX_CONSECUTIVE_FAILURES || (lastThree.length === MAX_CONSECUTIVE_FAILURES && lastThree.every(run => run.result === "failed" || run.result === "stopped"));
    const over = now >= d.expiresTs || (runs?.length ?? 0) >= d.maxRuns;
    const state = inFlightSince !== null || runs?.[0]?.result === "asking" ? "asking" : over ? "over" : timesChanged ? "look" : failed ? "failed" : schedule.enabled ? "on" : "paused";
    const next = state !== "on" && state !== "paused" ? null : nextDueTs === null ? null : Math.max(nextDueTs, now);
    const agentId = schedule.runAs, provider = d.provider;
    const why = state === "look" ? TIMES_CHANGED : state !== "on" ? null
      : once(`${agentId}\n${provider}\n${d.ownerUserId}\n${d.toolsDigest ?? ""}`, () => planRefusal(workspace, unfenced, { ownerUserId: d.ownerUserId, agentId, provider, toolsDigest: d.toolsDigest }) ?? planLimit(workspace, agentId) ?? planMonth(workspace, `session:LOCAL_USER:${d.ownerUserId}`, provider));
    return { id: schedule.id, question: schedule.goal, agentId, ownerUserId: d.ownerUserId, provider, model: d.model ?? null, when, timeZone: schedule.calendar?.timeZone ?? null,
      until: d.expiresTs, times: d.maxRuns, maxTokens: d.maxTokens, reads: d.toolsDigest && d.maxSteps ? { toolsDigest: d.toolsDigest, maxSteps: d.maxSteps } : null, state, next: next !== null && next < d.expiresTs ? next : null, why, runs,
      editable: !d.followUp && (when.kind !== "every" || (when.ms % HOUR === 0 && when.ms <= DAY)), signed: YAML.stringify(schedule), fingerprint: definition };
  }) };
}

/** The clock of the person, by the name under which AMC knows it. */
function zoneOf(asked: string): string {
  try { return new Intl.DateTimeFormat("en", { timeZone: asked }).resolvedOptions().timeZone; }
  catch { return refuse("PLAN_ZONE", "AMC does not know this time zone. Write it like Europe/Berlin."); }
}
function instant(timeZone: string, date: string, clock: string): number {
  if (Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) refuse("PLAN_DAY", "This day is not in the calendar. Choose another one.");
  return wallInstant(timeZone, date, Number(clock.slice(0, 2)), Number(clock.slice(3)))
    ?? refuse("PLAN_TIME", "This time does not exist on that day, because the clocks change. Choose another time.");
}

/** What stands in the signed text only when an owner lets the plan read this folder. `toolsDigest` is the signed list of tools of today (planAdmission.ts). */
function filesOf({ readsFolder, maxSteps }: PlanInput, toolsDigest: string | undefined): { scope: string[]; dispatch: { toolsDigest: string; maxSteps: number } } | null {
  if (!readsFolder) return null;
  if (toolsDigest === undefined) return conflict("PLAN_FILES", "A plan cannot open the files of this folder now.");
  const steps = maxSteps ?? USUAL_PLAN_STEPS;
  if (!Number.isInteger(steps) || steps < 2 || steps > MOST_PLAN_STEPS) refuse("PLAN_STEPS", `The steps for one answer go from 2 to ${MOST_PLAN_STEPS}.`);
  return { scope: ["READ_ONLY"], dispatch: { toolsDigest, maxSteps: steps } };
}

/** The plan as it would be signed. It checks the words of the form and changes nothing. */
export function draftPlan(input: PlanInput, ownerUserId: string, now = Date.now(), toolsDigest?: string): Schedule {
  const question = input.question.trim();
  if (!question) refuse("PLAN_QUESTION", "Write the question first.");
  if (Buffer.byteLength(question) > NATIVE_TASK_MAX_TEXT_BYTES) refuse("PLAN_QUESTION", "This question is too long for a plan. Make it shorter.");
  try { assertQueueText({ clientRequestId: "", agentId: "", provider: "stub", tools: "none", prompt: question }); }
  catch { refuse("PLAN_PRIVATE", "This question holds something that looks like a password, a key or a personal detail. A plan keeps its words in the signed file, so take it out first."); }
  const timeZone = zoneOf(input.timeZone), startAt = new Date(now).toISOString();
  const common = { version: 1, timeZone, tzdbVersion: process.versions.tz, startAt, gap: "skip", fold: "earlier", missed: "skip" };
  const { when } = input;
  let times = 1, expiresTs = 0, times_ = {};
  if (when.kind === "once") {
    const at = instant(timeZone, when.day, when.time);
    if (at <= now) refuse("PLAN_PAST", "This time is over. Choose a later one.");
    if (at > now + 366 * DAY) refuse("PLAN_DAY", "Choose a day within a year.");
    expiresTs = at + ONCE_WAITS;
    times_ = { calendar: { ...common, kind: "at", at: new Date(at).toISOString() } };
  } else {
    if (input.until === null) return refuse("PLAN_DAY", "Choose the last day of the plan.");
    expiresTs = instant(timeZone, input.until, "23:59") + 59_999;
    if (expiresTs <= now) refuse("PLAN_DAY", "The last day is over. Choose a later one.");
    if (expiresTs > now + 366 * DAY) refuse("PLAN_DAY", "Choose a day within a year.");
    times = input.times ?? 0;
    if (!Number.isInteger(times) || times < 1) refuse("PLAN_TIMES", "Say how many times AMC may ask, from 1 to 32.");
    if (times > MOST_RUNS) refuse("PLAN_TIMES", "32 times is the most. Then AMC asks you whether to go on.");
    if (when.kind === "hours") times_ = { everyMs: when.hours * HOUR };
    else {
      const days = [...new Set(when.days)].sort((a, b) => a - b), clock = { hour: Number(when.time.slice(0, 2)), minute: Number(when.time.slice(3)) };
      times_ = { calendar: { ...common, ...clock, ...(days.length === 7 ? { kind: "daily" } : days.length === 1 ? { kind: "weekly", weekday: days[0] } : { kind: "days", weekdays: days }) } };
    }
  }
  const usual = chatMaxTokens(input.provider, input.model), maxTokens = input.maxTokens ?? usual;
  if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > CHAT_MAX_TOKENS) refuse("PLAN_LENGTH", `The length of an answer goes from 1 to ${CHAT_MAX_TOKENS} tokens.`);
  const files = filesOf(input, toolsDigest);
  const parsed = z.unknown().transform((value, context) => { try { return parseScheduleDefinition(value); } catch { context.addIssue("no"); return z.NEVER; } }).safeParse({
    id: input.id ?? `plan-${randomBytes(6).toString("hex")}`, runAs: input.agentId, goal: question, maxRounds: 1, ...times_, enabled: true, ...(files && { scope: files.scope }),
    dispatch: { kind: "timer", ownerUserId, provider: input.provider, ...(input.model === null ? {} : { model: input.model }), maxTokens, maxRuns: times, expiresTs, ...files?.dispatch } });
  return parsed.success ? parsed.data : refuse("PLAN_INVALID", "AMC cannot keep this plan. Look at the question, the AI and the name of the model.");
}

export type PlanChange = { readonly kind: "put"; readonly schedule: Schedule } | { readonly kind: "enable" | "disable" | "remove" | "reset-failures"; readonly id: string };

/** What stands in the way of a change, before anybody types a password. */
export function assertPlanChange(workspace: string, change: PlanChange, seen: string, cards: ReturnType<typeof readPlans>): void {
  if (getMode(workspace) !== "owner") conflict("PLAN_MODE", "This workspace is set to agent mode, so nobody signs a plan here. In a terminal in this folder, type amc mode owner.");
  if (cards.digest !== seen) throw changedMeanwhile("PLAN_CHANGED");
  const id = change.kind === "put" ? change.schedule.id : change.id, card = cards.plans.find(one => one.id === id);
  if (change.kind !== "put" && !card) throw new StepRefusal(404, "PLAN_UNKNOWN", "AMC has no plan with this name. Open the page again.");
  if (card?.state === "asking" && change.kind !== "disable") conflict("PLAN_ASKS", "This plan asks its AI right now. Wait for the answer, or press Pause.");
  if (change.kind === "enable" && card?.state === "look") conflict("PLAN_LOOK", TIMES_CHANGED);
}

/** Signs the change and publishes it. An error of the signer or of the disk stays out of the answer. */
export async function changePlans(workspace: string, change: PlanChange, seen: string): Promise<void> {
  try { await manageScheduleAsync(workspace, seen, change); }
  catch (error) {
    if (error instanceof Error && /digest changed/.test(error.message)) throw changedMeanwhile("PLAN_CHANGED");
    conflict("PLAN_NOT_SAVED", "AMC could not sign the plan. Open the page again and look at the list. If it happens again, type amc doctor in a terminal.");
  }
}
