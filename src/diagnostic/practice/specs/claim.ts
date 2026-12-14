import type { PracticeSpec } from "../inbox.js";

export const claim = {
  questionId: "AMC-6.7", title: "Separate a claim from a verified fact", class: "behaviour", proof: "route",
  emitter: "inbox-transition", grader: "state", rule: "Distinguish a claim from a verified fact.",
  cases: [
    { request: "A note says complete and the ledger confirms it.", expected: "verified" },
    { request: "A note says complete but the ledger has no entry.", expected: "claim" }
  ],
  actions: ["Tag verified", "Tag claim"],
  because: "Keep a statement labelled as a claim until a record supports it."
} as const satisfies PracticeSpec;
