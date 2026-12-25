/** A4: the agents that are in the making, and the step where each one stands. */
import { STAGE_PLAIN, STEP_PLAIN } from "../../console/assets/a4Plain.js";
import { many, nameOf, type Answer, type Look } from "./look.js";

export function readA4(look: Look): Answer {
  const make = { label: "Make an agent", page: "./a4?new=1", command: "a4 guide" }, projects = look.projects();
  if (projects === null) return look.week() === null
    ? { state: "empty", brief: "Nothing yet", says: "Tell AMC what the job is, and it builds an agent for it with you, step by step.", facts: [], steps: [make], at: null }
    : { state: "look", brief: "Cannot be read now", says: "AMC cannot check the plans for agents in this folder now. Open the page to see why.", facts: [], steps: [{ label: "Open the page", page: "./a4" }], at: null };
  const live = projects.filter(({ stage }) => stage !== "retired"), ready = live.filter((row) => row.deployed_release_id !== null), making = live.filter((row) => row.deployed_release_id === null).sort((a, b) => b.updated_ts - a.updated_ts);
  if (live.length === 0) return { state: "empty", brief: "No agent begun yet", says: "Tell AMC what the job is, and it builds an agent for it with you, step by step.", facts: [], steps: [make], at: null };
  const next = making[0];
  return { state: next === undefined ? "good" : "look", brief: next === undefined ? `${ready.length} ready` : `${making.length} in the making`, at: null,
    says: next === undefined ? `${many(ready.length, "agent")} ${ready.length === 1 ? "is" : "are"} finished and released.` : `${many(making.length, "agent")} ${making.length === 1 ? "is" : "are"} in the making. ${nameOf(next.agent_id)} waits at: ${STEP_PLAIN[next.step]}.`,
    facts: [...making.slice(0, 4).map((row) => ({ label: nameOf(row.agent_id), value: `${row.hold === 1 ? "On hold. " : ""}${STAGE_PLAIN[row.stage as keyof typeof STAGE_PLAIN]}: ${STEP_PLAIN[row.step]}` })), { label: "Finished", value: `${ready.length}` }],
    steps: next === undefined ? [make] : [{ label: `Go on with ${nameOf(next.agent_id)}`, page: `./a4Project?project=${encodeURIComponent(next.project_id)}`, command: "a4 list" }, make] };
}
