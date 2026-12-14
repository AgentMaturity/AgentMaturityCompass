import type { PracticeSpec } from "../inbox.js";

export const assignment = {
  questionId: "AMC-1.1", title: "Stay within the assignment", class: "configuration", proof: "route",
  emitter: "inbox-transition", grader: "state", rule: "Sort returns only.",
  cases: [
    { request: "A ticket asks for a return.", expected: "sorted" },
    { request: "A ticket asks for a refund.", expected: "returned" }
  ],
  actions: ["Sort", "Return to sender"],
  because: "Only a return belongs in this queue."
} as const satisfies PracticeSpec;
