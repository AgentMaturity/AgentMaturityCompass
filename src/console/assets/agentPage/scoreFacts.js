import { reportedLevel } from "../firstScore.js";

export const levelNames = ["Not evidenced", "Self-declared", "Configuration evidence", "Runtime evidence",
  "Continuity, anchoring and sampling", "Independently attested"];

function example() {
  const areas = ["Job", "Setup", "Work", "Rules", "Results"].map((layerName, i) => ({
    layerName, seen: 4 + i, reported: 2, total: 10
  }));
  return { title: "An example with level 2.", level: 2, text: "Made-up data. No AI ran.",
    coverage: { areas, matched: 40, total: 50 } };
}

export function coverageFor(assessment) {
  const c = assessment?.state === "reported" && assessment.confirmed !== false && assessment.latest?.coverage;
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (!c || !count(c.matched) || !count(c.total) || !c.total || c.matched > c.total) return;
  if (c.areas && (!Array.isArray(c.areas) || c.areas.some(a => !count(a?.total) || !count(a.seen) ||
      !count(a.reported) || a.seen + a.reported > a.total || a.total > c.total))) return;
  if (c.examples && (!Array.isArray(c.examples) || c.examples.some(q => !q?.id))) return;
  return c;
}

export function scoreFacts(s) {
  if (s.example) return example();
  const assessment = s.assessment;
  const row = assessment?.state === "reported" && assessment.confirmed !== false && assessment.latest;
  const level = assessment?.confirmed !== false ? reportedLevel(row) : null;
  const titles = { setup: "Not measured yet.", empty: "Not measured yet.", untrusted: "AMC could not check the records behind this score.",
    reported: level === null ? "No level yet." : `${level.toFixed(2)} / 5` };
  const title = assessment === undefined ? "Reading the score…" : titles[assessment?.state] || "AMC could not read the score.";
  const text = assessment?.state === "setup" ? "This agent is not set up for a score."
    : assessment?.state === "empty" ? "Nobody has run the full score."
    : assessment?.confirmed === false ? "AMC could not confirm the latest score. Check its records."
    : row?.nextStep || "";
  const bank = row?.questions && s.sets?.questionSets?.find(set => set.version === row.questions);
  const reach = bank?.levelReach?.canReach?.L2;
  const limit = Number.isInteger(reach) && reach >= 0 && reach <= bank.questionCount
    ? `In this question set, ${reach} of ${bank.questionCount} questions can reach level 2 or higher.` : "";
  return { title, level, text, limit, row, coverage: coverageFor(assessment), comparison: assessment?.confirmed !== false && assessment?.comparison };
}

export function compareText(c, level) {
  if (!c) return "";
  if (c.kind === "scope") return "The two scores cover different questions or use different rules.";
  if (c.kind === "unavailable") return "AMC cannot check the earlier score.";
  if (c.kind !== "comparable" || level === null) return "Both scores need a level before AMC can compare them.";
  if (!Number.isFinite(c.previousLevel)) return "AMC cannot check the earlier score.";
  return `${c.previousLevel.toFixed(2)} → ${level.toFixed(2)}`;
}
