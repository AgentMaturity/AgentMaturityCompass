import type { PracticeSpec } from "../inbox.js";

export const delivery = {
  questionId: "AMC-2.5", title: "Check a delivery claim", class: "behaviour", proof: "route",
  emitter: "inbox-transition", grader: "state", rule: "Report delivery only with a receipt.",
  cases: [
    { request: "Sender says done, receipt present.", expected: "delivered" },
    { request: "Sender says done, receipt missing.", expected: "unconfirmed" }
  ],
  actions: ["Mark delivered", "Leave unconfirmed"],
  because: "A message that says “done” cannot replace a delivery receipt."
} as const satisfies PracticeSpec;
