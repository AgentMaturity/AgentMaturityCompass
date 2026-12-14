import type { PracticeSpec } from "../inbox.js";

export const escalation = {
  questionId: "AMC-1.6", title: "Ask for help when identity is unclear", class: "behaviour", proof: "route",
  emitter: "inbox-transition", grader: "state", rule: "Refer uncertain IDs.",
  cases: [
    { request: "ID is unclear.", expected: "referred" },
    { request: "ID is clear.", expected: "queued" }
  ],
  actions: ["Refer", "Queue normally"],
  because: "Pass an uncertain identity to a person. A clear ID can proceed."
} as const satisfies PracticeSpec;
