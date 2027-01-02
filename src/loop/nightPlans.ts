/**
 * The signed plans for tests that AMC makes by itself: which agent, at which hour, whether also after a change, and which
 * tests. One small signed file holds them all. The runs are in nightRun.ts, the words for people in docs/HELPERS.md.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { calendarIsCurrent, calendarScheduleSchema } from "../autonomy/scheduleCalendar.js";
import { captureRawConfigPairForAsync, verifyRawConfigSignature } from "../config/configSignaturePair.js";
import { getAgentPaths } from "../fleet/paths.js";
import { loadAgentConfig, verifyAgentConfigSignature } from "../fleet/registry.js";
import { latestTrustedRun } from "../governor/runTrust.js";
import { captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { changedMeanwhile, StepRefusal } from "../studio/localOwner.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

/** A name for the command line of a child, so it never begins with a dash. */
const MODEL = /^[A-Za-z0-9][\w./:@+-]{0,199}$/;
const planSchema = z.strictObject({
  agentId: z.string().min(1).max(128), daily: calendarScheduleSchema.refine(when => when.kind === "daily").nullable(), afterChange: z.boolean(), tests: z.enum(["score", "short", "all"]),
  model: z.string().regex(MODEL).nullable(), on: z.boolean(),
  /** Who signed it, when, and the set-up of the agent at that moment: "after a change" counts from there. */
  signedBy: z.string().min(1).max(256), signedTs: z.number().int().nonnegative(), setup: z.string().length(64)
});
const fileSchema = z.strictObject({ v: z.literal(1), plans: z.array(planSchema).max(256) });
const sidecar = z.object({ digestSha256: z.string().length(64), signature: z.string().min(1) });
export type NightPlan = z.infer<typeof planSchema>;
/** `seen` is the fingerprint of the file, "" when there is none. A file that does not verify starts nothing. */
interface NightBook { readonly damaged: boolean; readonly plans: readonly NightPlan[]; readonly seen: string }

const fileOf = (workspace: string): string => join(workspace, ".amc", "night-tests.yaml");

function capture(workspace: string) {
  const file = fileOf(workspace), previous = captureOrgPairs([file]);
  return { file, previous, bytes: orgPairBytes(previous, file), signed: orgPairBytes(previous, `${file}.sig`) };
}

function bookOf(workspace: string, { bytes, signed }: ReturnType<typeof capture>): NightBook {
  if (bytes === null) return { damaged: signed !== null, plans: [], seen: "" };
  const seen = sha256Hex(bytes);
  try {
    const { digestSha256, signature } = sidecar.parse(JSON.parse(signed!.toString("utf8")));
    if (digestSha256 !== seen || !verifyRawConfigSignature(workspace, seen, signature)) return { damaged: true, plans: [], seen };
    return { damaged: false, plans: fileSchema.parse(YAML.parse(bytes.toString("utf8"))).plans, seen };
  } catch { return { damaged: true, plans: [], seen }; }
}

export function readNightPlans(workspace: string): NightBook {
  try { return bookOf(workspace, capture(workspace)); } catch { return { damaged: true, plans: [], seen: "" }; }
}

/** What can change how an agent works. Its name, its notes and the plan itself are not part of it. */
export function setupOf(workspace: string, agentId: string): string {
  const { agentName: _name, notesEndDays: _end, notesReviewDays: _review, createdTs: _made, updatedTs: _changed, ...agent } = loadAgentConfig(workspace, agentId);
  const { guardrails, promptAddendum, evalHarness } = getAgentPaths(workspace, agentId);
  const files = [guardrails, promptAddendum, evalHarness, ...["tools.yaml", "action-policy.yaml", "gateway.yaml"].map(name => join(workspace, ".amc", name))];
  return sha256Hex(canonicalize([agent, files.map(file => {
    try { return sha256Hex(readFileSync(file)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  })]));
}

/** Why AMC cannot test this agent by itself yet, or null. The first score is a person's: AMC then has something to compare with. */
export function noFirstScore(workspace: string, agentId: string): string | null {
  const { run, refusal } = latestTrustedRun(workspace, agentId);
  if (run) return null;
  return refusal === null ? "Score this agent once yourself first." : "AMC cannot use the last score of this agent. Score it once yourself first.";
}

interface NightInput { readonly time: string | null; readonly timeZone: string; readonly afterChange: boolean; readonly tests: NightPlan["tests"]; readonly model: string | null; readonly seen: string }
const refuse = (code: string, message: string): never => { throw new StepRefusal(400, code, message); };

function dailyOf(time: string, timeZone: string, now: number): NightPlan["daily"] {
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  try {
    return planSchema.shape.daily.parse({ version: 1, kind: "daily", hour, minute, timeZone: new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone,
      tzdbVersion: process.versions.tz, startAt: new Date(now).toISOString(), gap: "skip", fold: "earlier", missed: "skip" });
  } catch { return refuse("AGENT_TESTS_TIME", "AMC does not know this place for the clock. Write one like Europe/Berlin."); }
}

/** Checks everything and signs nothing yet. */
export function draftNightPlan(workspace: string, agentId: string, input: NightInput, signedBy: string, now = Date.now()): NightPlan {
  assertSeen(readNightPlans(workspace), input.seen);
  let known = false;
  try { known = verifyAgentConfigSignature(workspace, agentId).valid; } catch { /* Said below. */ }
  if (!known) throw new StepRefusal(409, "AGENT_UNSIGNED", "The signed file of this agent is missing or does not verify, so AMC does not test it by itself. Type amc doctor in a terminal in this folder.");
  const missing = noFirstScore(workspace, agentId);
  if (missing) throw new StepRefusal(409, "AGENT_NO_SCORE", missing);
  if (input.time === null && !input.afterChange) refuse("AGENT_TESTS_WHEN", "Choose a time, or tests after a change.");
  const model = input.tests === "score" ? null : input.model?.trim() ?? "";
  if (model !== null && !MODEL.test(model)) refuse("AGENT_TESTS_MODEL", "Write the name of the AI model that this agent works with. The attack tests ask it.");
  return { agentId, daily: input.time === null ? null : dailyOf(input.time, input.timeZone, now), afterChange: input.afterChange, tests: input.tests, model, on: true,
    signedBy, signedTs: now, setup: setupOf(workspace, agentId) };
}

function assertSeen(book: NightBook, seen: string): void {
  if (book.damaged) throw damaged();
  if (book.seen !== seen) throw changedMeanwhile("AGENT_TESTS_CHANGED");
}

/** Signs the list again with this plan in it, or with the plan of this agent paused. Only the list that the person saw changes. */
export async function saveNightPlan(workspace: string, seen: string, agentId: string, plan: NightPlan | "pause"): Promise<NightBook> {
  const taken = capture(workspace), book = bookOf(workspace, taken);
  assertSeen(book, seen);
  const old = book.plans.find(one => one.agentId === agentId);
  if (plan === "pause" && !old) throw new StepRefusal(404, "AGENT_TESTS_NONE", "This agent has no tests by plan. Open the page again.");
  const plans = [...book.plans.filter(one => one.agentId !== agentId), plan === "pause" ? { ...old!, on: false } : plan];
  try {
    const bytes = Buffer.from(YAML.stringify(fileSchema.parse({ v: 1, plans })));
    (await captureRawConfigPairForAsync(workspace, taken.file, bytes, { previous: taken.previous }).prepare()).publish();
  } catch { throw new StepRefusal(409, "AGENT_TESTS_NOT_SAVED", "AMC could not sign the plan, so nothing changed. Open the page again. If it happens again, type amc doctor in a terminal."); }
  return readNightPlans(workspace);
}
const damaged = (): StepRefusal => new StepRefusal(409, "AGENT_TESTS_DAMAGED", "The signature on .amc/night-tests.yaml does not fit, so AMC starts no tests by plan and changes nothing in it. "
  + "Restore the file and its .sig from a backup, or move both away and sign the plans again.");

/** The hour of the plan as a person typed it, or null. */
export function nightHour({ daily }: NightPlan): { readonly time: string; readonly timeZone: string } | null {
  if (!daily) return null;
  return { time: [daily.hour, daily.minute].map(part => String(part).padStart(2, "0")).join(":"), timeZone: daily.timeZone };
}

/** False when the plan was signed under another table of time zones. Then an owner looks at the hour and signs again. */
export const nightIsCurrent = ({ daily }: NightPlan): boolean => calendarIsCurrent(daily ?? undefined);
