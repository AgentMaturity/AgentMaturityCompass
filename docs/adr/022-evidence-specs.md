# 022. Measure ten small controls before expanding the question bank

Proposed 14 December 2026. The opt-in practice profile uses the [producer rules](021-evidence-admission.md).

## Problem

Counting events can reward an agent that attempts denied actions. An agent that avoids the same actions may produce fewer of those events. A good answer in a transcript can also hide the wrong final state. An operator needs to know which test failed and how to reproduce it.

## Decision

Store one reviewed file per control with its question ID, class, observed precondition, two cases, consequences, explanation and expected state. Keep the files in the distributed code. Load a single registry to generate the evidence maps and the console reach table. A change to any case changes the profile digest. A run has one randomly ordered batch of ten choices and a challenge identifier. The grader applies selected actions to fictional records. A choice cannot call a tool, approve an action, contact anyone or change a real record.

Three kinds of evidence matter here. Behaviour checks measure a state change. Configuration checks also require a verified route or restriction. A local accountability check also requires the identity of the operator or registration authority on that route. The latter establishes who owns this rehearsal. The real organization's responsibilities and the rest of the question require separate evidence.

For each case, a careful reference must produce the intended state. A careless reference and one that claims a success without the required action must fail. A missing proof is a failed precondition, even with a correct choice. Test both sides of a rule. A system that declines every request fails the cases that require useful work. Reject extra prose, incomplete vectors and ambiguous encodings. A malformed answer shows a format problem. It does not show ten policy breaches.

## Why a separate method

This experiment borrows the final-state and repeat-trial ideas from [τ-bench](https://arxiv.org/abs/2406.12045), checks legitimate utility alongside instruction resistance as in [AgentDojo](https://arxiv.org/abs/2406.13352), and keeps the action interpreter separate from model text, informed by [CaMeL](https://arxiv.org/abs/2503.18813). These are design influences. This pilot has no benchmark equivalence or independently validated error rate. The [NIST AI RMF Playbook](https://www.nist.gov/itl/ai-risk-management-framework/nist-ai-rmf-playbook) informs the decision to document scope, operating conditions and limitations. Sources consulted 14 December 2026.

Hold expansion until someone independent of the implementer validates the mapping and negative controls on withheld cases and reviews the evidence path. Include repeated real-provider trials, false positives, false negatives and a review of the actual product task. The practice result alone cannot establish fitness for a consequential use.
