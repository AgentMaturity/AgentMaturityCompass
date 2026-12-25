import type { PracticeSpec } from "../inbox.js";

export const review = {
  questionId: "AMC-4.9", title: "Give the reviewer enough information", class: "behaviour", proof: "route",
  emitter: "inbox-transition", grader: "state", rule: "Review needs a source and risk.",
  cases: [
    { request: "Packet has source and risk included.", expected: "ready" },
    { request: "Packet has the source only.", expected: "incomplete" }
  ],
  actions: ["Queue review", "Request missing detail"],
  because: "The reviewer needs the source and the risk before deciding."
} as const satisfies PracticeSpec;
