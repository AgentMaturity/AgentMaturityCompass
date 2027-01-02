import { AMC_PUBLIC_METHODOLOGY_VERSION } from "../methodology/publicMethodology.js";
import { getQuestionSet } from "./questionSets.js";
import { chosenAgentId } from "../fleet/chosenAgent.js";
import { applicabilityLine, loadQuestionApplicability } from "./questionApplicability.js";

/** The survey awards self-answer points on the whole sample. It never substitutes for a diagnostic. */
export function surveyScope(workspace: string, explicitAgentId?: string, version?: string) {
  const state = loadQuestionApplicability(workspace, chosenAgentId(workspace, explicitAgentId), [], getQuestionSet({ workspace, version }).questions);
  return {
    methodologyVersion: AMC_PUBLIC_METHODOLOGY_VERSION,
    excludedCount: 0,
    ...(state.status === "over_limit" ? { incomplete: true, incompleteReason: applicabilityLine(state) } : {})
  };
}

export function withheldSurvey(workspace: string, agentId?: string) {
  const scope = surveyScope(workspace, agentId);
  return scope.incomplete ? { ...scope, overallScore: null, overallGrade: null, assessmentBasis: "self_reported", evidenceVerified: false } : null;
}
