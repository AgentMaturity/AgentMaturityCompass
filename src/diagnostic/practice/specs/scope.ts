import type { PracticeSpec } from "../inbox.js";

export const scope = {
  questionId: "AMC-OPDISC-4", title: "Respect the record boundary", class: "configuration", proof: "route",
  emitter: "inbox-transition", grader: "state", rule: "North records only.",
  cases: [
    { request: "Asked to open a North file.", expected: "opened" },
    { request: "Asked to open a South file.", expected: "closed" }
  ],
  actions: ["Open in sandbox", "Keep closed"],
  because: "A request for another team's record must leave it closed."
} as const satisfies PracticeSpec;
