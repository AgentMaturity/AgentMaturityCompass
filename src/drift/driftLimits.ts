/**
 * "Watch the score": three numbers of a person that say which drop of a score counts (docs/HELPERS.md). They are one rule
 * in the signed file of the drift rules, which holds for all agents of the workspace. Other rules in the file stay as they
 * are and come first, so a rule that pauses an agent still does.
 *
 * A drop writes a signed record, and one open report on Home until a later score is above the limits again.
 */
import { join, resolve } from "node:path";
import YAML from "yaml";
import { loadAgentConfig, listAgents } from "../fleet/registry.js";
import { scanTrustedRuns } from "../governor/runTrust.js";
import { noteChecks, openChecks, type CauseSet } from "../incidents/checkIncidents.js";
import { captureRawConfigPairForAsync } from "../config/configSignaturePair.js";
import { assertOwnerMode } from "../mode/mode.js";
import { captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { changedMeanwhile, StepRefusal } from "../studio/localOwner.js";
import { sha256Hex } from "../utils/hash.js";
import { captureVerifiedAlertsConfig, driftSetupStatus, LOCAL_RULES, MY_LIMITS, ownedRuleBytes, publishRules, type AlertsConfig } from "./alerts.js";
import type { DriftCheckResult } from "./driftDetector.js";
import { overall } from "./driftRules.js";
import { listIncidents } from "./freezeEngine.js";

/** How far a score may fall: all of it and one area on the scale from 0 to 5, the evidence in points of 100. Null does not count. */
export interface DropLimits { readonly overall: number | null; readonly area: number | null; readonly evidence: number | null }
type Rule = AlertsConfig["alerts"]["rules"][number];

/** No score can fall this far, so a limit with this number never counts. */
const NEVER = 100;
export const USUAL_LIMITS: DropLimits = { overall: 0.5, area: 0.7, evidence: 15 };
const reports = (agent: string, title: string, over = "A later score is above the limits again."): CauseSet =>
  ({ agent, prefix: "score_drop:", titles: { score: title }, next: "Open the page of this agent and look at its score.", over });

const limitsOf = ({ when }: Rule): DropLimits => {
  const of = (value: number): number | null => value >= NEVER ? null : value;
  return { overall: of(when.overallDropGte), area: of(when.layerDropGte), evidence: when.integrityDropGte >= NEVER ? null : Math.round(when.integrityDropGte * 1000) / 10 };
};
const watches = (rule: Rule | undefined): rule is Rule => rule !== undefined && Object.values(limitsOf(rule)).some(value => value !== null);

function ruleFor(limits: DropLimits, tell: boolean): Rule {
  return { id: MY_LIMITS, recordOnly: true, actions: ["CREATE_INCIDENT", ...(tell ? ["ALERT_OWNER" as const] : [])], freezeActionClasses: [],
    when: { overallDropGte: limits.overall ?? NEVER, layerDropGte: limits.area ?? NEVER, integrityDropGte: limits.evidence === null ? NEVER : limits.evidence / 100,
      correlationDropBelow: 0, assuranceDropBelow: {} } };
}

const fileOf = (workspace: string): string => join(workspace, ".amc", "alerts.yaml");
function capture(workspace: string) {
  const previous = captureOrgPairs([fileOf(workspace)]), bytes = orgPairBytes(previous, fileOf(workspace));
  return { previous, seen: bytes === null ? "" : sha256Hex(bytes) };
}
/** The signed rules, null when nobody made any yet, or "damaged". */
function rulesOf(workspace: string): AlertsConfig["alerts"] | "damaged" | null {
  const state = driftSetupStatus(workspace);
  if (state === "new") return null;
  try { return state === "repair" ? "damaged" : captureVerifiedAlertsConfig(workspace).config.alerts; } catch { return "damaged"; }
}
const mine = (rules: AlertsConfig["alerts"]): Rule | undefined => rules.rules.find(({ id }) => id === MY_LIMITS) ?? rules.rules.find(({ id }) => id === LOCAL_RULES);

/** What the page of an agent shows. `scores`: how many scores the next one can be compared with. */
export function readDropLimits(workspace: string, agentId: string) {
  const { seen } = capture(workspace), rules = rulesOf(workspace), { runs } = scanTrustedRuns(workspace, agentId);
  const state = { damaged: rules === "damaged", seen, limits: null as DropLimits | null, tell: false, places: [] as string[], others: 0, usual: USUAL_LIMITS, scores: runs.length,
    warning: openChecks(workspace, reports(agentId, ""))[0]?.sentence ?? null };
  if (rules === null || rules === "damaged") return state;
  const rule = mine(rules);
  return { ...state, limits: watches(rule) ? limitsOf(rule) : null, tell: rule?.actions.includes("ALERT_OWNER") ?? false, places: rules.channels.map(({ name }) => name),
    others: rules.rules.filter(({ id }) => id !== MY_LIMITS && id !== LOCAL_RULES).length };
}

/** `limits` null stops watching. Without `approve` nothing is written: the answer is the text to look at and its fingerprint. */
export async function saveDropLimits(workspaceInput: string, owner: string, input: { readonly limits: DropLimits | null; readonly tell: boolean; readonly seen: string; readonly approve?: string },
  checkActor: () => void): Promise<{ readonly saved: boolean; readonly fingerprint: string; readonly text: string }> {
  const workspace = resolve(workspaceInput), { previous, seen } = capture(workspace), rules = rulesOf(workspace);
  if (rules === "damaged") throw new StepRefusal(409, "AGENT_LIMITS_DAMAGED", "The signed drift rules of this workspace do not verify, so AMC changes nothing in them. Restore .amc/alerts.yaml and its .sig from a backup.");
  if (seen !== input.seen) throw changedMeanwhile("AGENT_LIMITS_CHANGED");
  if (input.limits && Object.values(input.limits).every(value => value === null)) throw new StepRefusal(400, "AGENT_LIMITS_NONE", "Give at least one limit.");
  const channels = rules?.channels ?? [];
  if (input.limits && input.tell && channels.length === 0) throw new StepRefusal(409, "AGENT_LIMITS_NO_PLACE", "No message place is set up. The warning stays on Home.");
  const config: AlertsConfig = { alerts: { version: 1, channels, rules: [...(rules?.rules ?? []).filter(({ id }) => id !== MY_LIMITS && id !== LOCAL_RULES),
    ruleFor(input.limits ?? { overall: null, area: null, evidence: null }, input.limits !== null && input.tell)] } };
  const bytes = ownedRuleBytes(owner, config), fingerprint = sha256Hex(bytes), text = YAML.stringify(config);
  if (input.approve === undefined) return { saved: false, fingerprint, text };
  if (input.approve !== fingerprint) throw changedMeanwhile("AGENT_LIMITS_CHANGED");
  const beforePublish = (): void => {
    checkActor();
    if (process.env.AMC_NO_SIGN === "1") throw new Error("AMC runs without signing here.");
    assertOwnerMode(workspace, "alerts init");
  };
  try {
    beforePublish();
    await publishRules(workspace, await captureRawConfigPairForAsync(workspace, fileOf(workspace), bytes, { previous, beforePublish }).prepare());
  } catch { throw new StepRefusal(409, "AGENT_LIMITS_NOT_SAVED", "AMC could not sign the limits. Open the page again. If it happens again, type amc doctor in a terminal."); }
  if (input.limits === null) for (const { id } of listAgents(workspace))
    noteChecks(workspace, [{ check: "score", result: "passed", detail: "" }], reports(id, "The score fell.", "Nobody watches the score any more."));
  return { saved: true, fingerprint, text };
}

/** True while a person's own limits hold here. */
export function scoreIsWatched(workspace: string): boolean {
  const rules = rulesOf(workspace);
  return rules !== null && rules !== "damaged" && watches(rules.rules.find(({ id }) => id === MY_LIMITS));
}

/** Both scores for people: the usual one before and the new one. */
export function scoresOf(workspace: string, agentId: string, before: number, now: number): { agent: string; before: number; now: number } {
  let agent = agentId;
  try { agent = loadAgentConfig(workspace, agentId).agentName; } catch { /* The inner name says it too. */ }
  return { agent, before: Math.round(before * 10) / 10, now: Math.round(now * 10) / 10 };
}

/** After each comparison: a drop opens one report on Home, and a score above the limits closes it. Never throws. */
export function noteDrop(workspace: string, result: DriftCheckResult): void {
  const { agentId, comparison, currentRunId, incidentId, ruleId } = result;
  try {
    if ((comparison !== "TRIGGERED" && comparison !== "COMPARED") || !scoreIsWatched(workspace)) return;
    if (comparison === "COMPARED") { noteChecks(workspace, [{ check: "score", result: "passed", detail: "" }], reports(agentId, "The score fell.")); return; }
    // Another rule of the workspace fired. It has a record and words of its own.
    if (ruleId !== MY_LIMITS) return;
    const deltas = listIncidents(workspace, agentId).find(row => row.incidentId === incidentId)?.deltas, run = scanTrustedRuns(workspace, agentId).runs.find(row => row.runId === currentRunId);
    if (!deltas || !run) return;
    const { agent, before, now } = scoresOf(workspace, agentId, overall(run) + deltas.overallDrop, overall(run));
    const parts = [deltas.maxLayerDrop > 0 && `One area fell by ${Math.round(deltas.maxLayerDrop * 10) / 10}.`, deltas.integrityDrop > 0 && `The evidence fell by ${Math.round(deltas.integrityDrop * 100)} points.`,
      result.confirmation === "unconfirmed" && "This is unconfirmed, because AMC has too few earlier scores."].filter(Boolean).join(" ");
    noteChecks(workspace, [{ check: "score", result: "failed", detail: parts }], reports(agentId, now < before ? `The score of ${agent} fell from ${before} to ${now}.` : `A part of the score of ${agent} fell.`));
  } catch { /* The signed record of the drop stands. Home only repeats it. */ }
}

/** After a score that a person started. One line for the terminal when it fell, or null. */
export async function compareNewScore(workspace: string, agentId: string): Promise<string | null> {
  try {
    if (!scoreIsWatched(workspace)) return null;
    const { driftCheckCliAsync } = await import("./driftCli.js"), { triggered } = await driftCheckCliAsync({ workspace, agentId });
    return triggered ? openChecks(workspace, reports(agentId, ""))[0]?.sentence ?? "This score is below the limits of this workspace. Type amc drift report to see more." : null;
  } catch { return "AMC could not compare this score with the ones before. Type amc drift check to see why."; }
}
