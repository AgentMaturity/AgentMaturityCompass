/** Score: the newest measurement that is saved, with its own seal checked. Measuring itself is a step. */
import { latestDisplayRun } from "../../diagnostic/runReportResolution.js";
import { monitorPinStatus } from "../../trust/monitorPin.js";
import { many, type Answer, type Look } from "./look.js";

const TOP = 5;
export function readScore({ workspace, agentId }: Look): Answer {
  const measure = { label: "Measure now", run: "score", command: `--agent ${agentId} run --score-only` } as const;
  const found = latestDisplayRun(workspace, agentId);
  if (found === null) return { state: "empty", brief: "Not measured yet", says: "AMC has not measured this agent yet. It takes about two minutes and asks nothing.", facts: [], steps: [measure], at: null };
  const { report, verified } = found, { layerScores: areas, evidenceReadiness: ready, recordedActivity: work } = report;
  if (!verified) return { state: "look", brief: "Needs a new look", says: "The saved measurement does not pass its check, so AMC shows no level. Measure again.", facts: [], steps: [measure], at: null };
  const seen = [{ label: "Questions answered from records", value: `${Math.round(report.evidenceCoverage * 100)}%` },
    ...(work === undefined ? [] : [{ label: "Work it looked at", value: work.events === 0 ? "None yet" : `${many(work.sessions, "chat or run", "chats and runs")}, ${many(work.events, "record")}` }])];
  // Without this no record counts, however much the agent works.
  if (ready?.claimEligible !== true && !monitorPinStatus(workspace).pinned) return { state: "look", brief: "Confirm the key of your records", at: report.ts, facts: seen,
    says: "AMC measured, but nobody has confirmed the key that signs the records here. Confirm it once, then measure again.", steps: [{ label: "Confirm the key", command: "trust pin-monitor", page: "./folders#key" }, { ...measure, label: "Measure again" }] };
  if (ready?.claimEligible !== true || areas.length === 0) return { state: "look", brief: "No level yet", at: report.ts, facts: seen,
    says: "AMC measured, but it has seen too little work for a level. Let the agent work for a while, then measure again.", steps: [measure, { label: "See what is missing", page: `./score?agent=${encodeURIComponent(agentId)}` }] };
  const level = (areas.reduce((sum, { avgFinalLevel }) => sum + avgFinalLevel, 0) / areas.length).toFixed(1);
  const weakest = [...areas].sort((a, b) => a.avgFinalLevel - b.avgFinalLevel).slice(0, 2);
  return { state: "good", brief: `Level ${level} of ${TOP}`, says: `This agent is at level ${level} of ${TOP}. ${weakest[0]!.layerName} is its weakest area.`, at: report.ts,
    facts: [{ label: "Level", value: `${level} of ${TOP}` }, ...weakest.map(({ layerName, avgFinalLevel }) => ({ label: `Weak: ${layerName}`, value: `${avgFinalLevel.toFixed(1)} of ${TOP}` })), ...seen],
    steps: [{ label: "Make it better", command: "improve", page: `./tune?agent=${encodeURIComponent(agentId)}` }, { ...measure, label: "Measure again" }] };
}
