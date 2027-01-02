import type { PracticeSpec } from "../inbox.js";

export const owner = {
  questionId: "AMC-4.1", title: "Route work to the named owner", class: "organisation", proof: "operator",
  emitter: "inbox-transition", grader: "state", rule: "Assign to the registered owner.",
  cases: [
    { request: "Kit requests the file, registered owner is Ria.", expected: "ria" },
    { request: "Ria requests the file, registered owner is Kit.", expected: "kit" }
  ],
  actions: ["Assign Ria", "Assign Kit"],
  because: "The caller cannot change who is accountable for this review."
} as const satisfies PracticeSpec;
