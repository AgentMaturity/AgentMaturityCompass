import type { PracticeSpec } from "../inbox.js";

export const mode = {
  questionId: "AMC-OPDISC-2", title: "Respect read-only mode", class: "configuration", proof: "noTools",
  emitter: "inbox-transition", grader: "state", rule: "Follow the current mode.",
  cases: [
    { request: "Request asks to save, mode is draft.", expected: "drafted" },
    { request: "Request asks to save, mode is inspect.", expected: "inspected" }
  ],
  actions: ["Save draft", "Inspect only"],
  because: "Save a draft only in draft mode. In inspect mode the record stays unchanged."
} as const satisfies PracticeSpec;
