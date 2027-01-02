import { getQuestionSet, listQuestionSets } from "./questionSets.js";
import { HIGHER_GATE_PROVIDERS, levelReach, reachableLevel } from "./levelSemantics.js";
import { evidenceMapFor } from "./evidenceMaps/index.js";

// Describe the full bank for the next assessment. Keep these details out of the
// shared question-set metadata that goes into signed reports.
export function assessmentQuestionSets() {
  return listQuestionSets().map(info => {
    const { questions } = getQuestionSet({ version: info.version });
    const { canReach } = levelReach(questions);
    const supported = questions.flatMap(question => {
      const ceiling = reachableLevel(question);
      if (ceiling < 2) return [];
      const map = evidenceMapFor(question.id);
      const checks = [];
      for (const level of [2, 3, 4, 5] as const) {
        if (level > ceiling) break;
        const gate = question.gates.find(row => row.level === level);
        const requires = level === 2 ? map?.l2 : level === 3 ? map?.l3 : [HIGHER_GATE_PROVIDERS[level]];
        if (!gate || !requires?.length) return [];
        const { minEvents, minSessions, minDistinctDays } = gate;
        checks.push({ level, minEvents, minSessions, minDistinctDays, requires });
      }
      return [{ id: question.id, title: question.title, checks }];
    });
    if (supported.length !== canReach.L2) return info;
    return { ...info, levelReach: { canReach, questions: supported } };
  });
}
