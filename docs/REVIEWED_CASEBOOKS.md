# Freeze reviewed examples for a held-out experiment

An operator can turn a published dataset revision into a signed casebook. Each selected example needs the original local review, a matching approved reference and a retained signed source projection for the selected agent. The freeze checks that provenance again at publication. It accepts 1–128 distinct examples. An executed held-out experiment needs at least two cases for its search/validation partition.

```sh
amc casebook freeze-reviewed --dataset support --revision "$REVISION" \
  --agent assistant --session-token-file "$OPERATOR_SESSION_FILE"
```

Use `--case` followed by the selected example IDs to freeze a subset. The output contains the casebook ID and revision. The casebook index commits to the dataset, its content digest and the selected examples. Each signed case contains the approved prompt, exact-answer digest, review digest, example digest and source-policy digest. Repeating the same selection returns the original book. Later edits to the dataset get a different revision. A changed answer must complete the review process again. The signed casebook remains usable after the live dataset changes.

```sh
amc casebook verify --agent assistant --casebook "$CASEBOOK_ID"
amc experiment create --agent assistant --name support-policy --casebook "$CASEBOOK_ID"
amc experiment set-baseline --agent assistant --experiment "$EXPERIMENT_ID" --config "$BASELINE"
amc experiment set-candidate --agent assistant --experiment "$EXPERIMENT_ID" --candidate-file "$SIGNED_CANDIDATE"
amc experiment run --agent assistant --experiment "$EXPERIMENT_ID" --mode supervise \
  --execute-trials --provider "$PROVIDER" --model "$MODEL"
```

A native trial receives the approved input and the arm’s configuration. Reviewed answer-only cases run with workspace tools and ambient instruction loading disabled. The native runner sends the exact prompt. The judge uses the case’s committed digest after execution. The comparison covers the final assistant text’s exact UTF-8 bytes, including case, spaces and line endings.

The judge requires the exact case-execution stamp, a completed trial, one closed signed native session, a completed model request, one complete turn and one readable assistant text block. Missing evidence, ambiguous answers or a trial without signed native output produce an unavailable result. A different verified answer fails. The experiment report preserves the evaluated case and its execution event IDs. A replayed synthetic source retains its source classification. The automated journey uses a deterministic in-process provider and test user sessions. [First-trace onboarding](OBSERVABILITY_ONBOARDING.md)
