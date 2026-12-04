# Run the six-operator workflow pilot

Give the facilitator two specific builds or hosted deployment identifiers, equivalent test permissions, a clean synthetic workspace per operator and the same fixture. Obtain permission to load the fixture into each target. Agree on starting state, task time limit, acceptable answer and required evidence before revealing the first assignment. Keep the answer key with the facilitator. Record connector, runtime, role, plan and any unavailable feature with the observation. This is a human study. Record exploratory rehearsals in a separate directory.

```sh
node examples/operator-study/pilot.mjs assign repeatable-seed build-one build-two > assignments.json
shasum -a 256 assignments.json
node examples/operator-study/pilot.mjs report assignments.json observations.json evidence "$TRUSTED_SHEET_SHA256" "$TRUSTED_OBSERVATIONS_SHA256" > summary.json
```

Record the sheet digest separately before the first participant starts. Supply that recorded value as `TRUSTED_SHEET_SHA256` when reporting. The sheet pins both the source trace and its answer key. After capture, have the observer independently record the digest of the exact observation file and give it to the analyst. Supply that second value as `TRUSTED_OBSERVATIONS_SHA256`.

Recruit across experience levels. Independently record each slot’s broad experience level, any matched alternative fixture identifiers, and assigned participant before the session. Keep the identity mapping with the facilitator. Each participant follows the numbered sequences for their slot. Each of six tasks has three participants starting in each condition. The seed fixes this crossover. Run each condition on a fresh equivalent case or reset the synthetic workspace. Use different matched examples when recall would reveal the answer. The fixed task sequence follows the operator workflow. Record potential carryover and task interruptions.

| Task | What the participant does | What the facilitator checks |
|---|---|---|
| Connect | Connect the supplied application and locate its first trace. | Correct trace and span identities, receipt, duplicates and interventions. |
| Diagnose | Find the failing operation and the answer discrepancy in the support session. | Compare cited source spans and reported cause to the private fixture key. |
| Review | Turn a failure into a regression example, retry the handoff and reopen the revision. | Signed origin, correct reviewed answer, single example and authorized second reviewer. |
| Compare | Decide between the two supplied candidates with incomplete and repeated observations. | Predeclared policy, paired denominator, missing costs and actual release decision. |
| Reverify | Use a trusted public key and frozen packet after changing the live inputs. | Authentic outcomes reproduced and an altered packet rejected. Record independently controlled hardware separately. |
| Accessible | Follow the trace through case, experiment and decision with the usual assistive technology and keyboard. | Check focus, status announcements and recovery from validation, loading, empty and denied states. |

For an accessibility session, use the participant's usual assistive technology or keyboard. Record the actual setup, focus loss, unannounced state changes and required interventions in deidentified observer evidence. Capacity and failover use a separate machine workload.

The facilitator records one JSON object per observed assignment in an array. Use the condition letters from the sheet. `elapsedMs` is the measured task duration, including interventions. It can be null for an unfinished task. Record correctness only for completed tasks. Every observation includes a SHA-256 for a deidentified observer record up to 1 MiB. Place its exact bytes in the evidence directory under that digest as a filename. Capture no credentials or participant names. Protect the evidence directory with the study's access policy.

```json
[{"participant":"P01","task":"connect","condition":"A","status":"completed","elapsedMs":104000,"correct":true,"interventions":0,"evidenceSha256":"<digest of locally retained observer record>"}]
```

Use `blocked`, `withdrawn` or `unavailable` for the other observed outcomes and set `correct` to null. Leave unobserved assignments out. The report verifies the assignment sheet, fixture and evidence bytes, rejects duplicate observations and gives per-condition denominators. Its paired time statistic is the median of B minus A for participants who completed that task correctly in both conditions. With no such pair the value is null. Timing depends on observer records and edition eligibility. Choose the confirmatory study sample size after reviewing pilot variation and missing observations.
