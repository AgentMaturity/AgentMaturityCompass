# Acknowledge and deliver a project monitor incident

A signed breach transition identifies an incident by its monitor and breach-window end time. A later recovery window closes that incident. The next breach starts its own incident with a fresh acknowledgment and silence state. Use `amc trace monitor history` to find the monitor revision and breach-window end. Every incident command requires a tracked workspace owner or a tracked operator with an active grant for the exact agent and project.

```sh
amc trace incident status <monitor> --agent default --project support --breach-end <ms> --session-token-file <session>
amc trace incident ack <monitor> --agent default --project support --breach-end <ms> --reason "Investigating the tool failure" --session-token-file <session>
amc trace incident silence <monitor> --agent default --project support --breach-end <ms> --until <future-ms> --reason "Maintenance" --session-token-file <session>
```

Acknowledgment records the first responder and reason. Silence applies until its expiry, at most 30 days ahead. It suppresses local delivery while active. Monitoring and recovery detection continue. Acknowledgment and silence cannot reopen a recovered incident. Status verifies the monitor history and signed action sequence. Each action identifies its actor and the digest of the prior action.

## Workspace-local delivery

```sh
amc trace incident configure-sink <monitor> --agent default --project support --sink operations --session-token-file <session>
amc trace incident deliver <monitor> --agent default --project support --breach-end <ms> --transition breach --session-token-file <session>
amc trace incident deliver <monitor> --agent default --project support --breach-end <ms> --transition recovery --session-token-file <session>
amc trace incident configure-sink <monitor> --agent default --project support --disable --session-token-file <session>
```

A configured name selects a file outbox inside the project metric directory. Delivery requires an explicit invocation. The outbox document contains the workspace, project, agent, transition, window, monitor/metric IDs, and record and evidence digests. Operator notes and trace payloads stay out of the notice. No network address or external credentials are accepted. A signed action records success or a bounded error code. Concurrent attempts for the same sink and transition share one delivery key. If a process exits after writing the notice and before signing the receipt, retry verifies the same bytes and completes the receipt. Repeated identical failures reuse their recorded error. An operator can repair the local sink and retry.

## Link a reviewed case or release decision

```sh
amc trace incident link-case <monitor> --agent default --project support --breach-end <ms> \
  --issue <fingerprint> --dataset support --revision <dataset-sha256> --example <example-id> \
  --session-token-file <session> --decision <saved-decision-packet>
```

Omit `--decision` to link the reviewed example alone. AMC verifies its local human review, dataset revision, scoped source identity, event hash and payload digest against a representative in that exact issue window. An issue window retains up to five representative spans per fingerprint. Choose one of these for linking. A portable case with a copied ID cannot establish a human review.

Adding a decision verifies the packet and report against the workspace's trusted key history, recomputes the historical policy decision and checks the signed frozen casebook, dataset revision, selected example digest and held-out membership. The receipt records the decision status and run identity, including failed or inconclusive outcomes. Deployment and subsequent recurrence require evidence of their own. A verified case link and a later decision link remain distinct audit events.

## Check for the same issue after a decision

Use the sequence number of a signed decision link in incident status to read subsequent monitor windows.

```sh
amc trace incident recurrence <monitor> --agent default --project support --breach-end <ms> \
  --link-sequence <number> --through <ms> --session-token-file <session>
```

The interval starts when the operator recorded the decision link. Each overlapping signed window identifies its evidence and the count of observed errors with the original fingerprint. A positive count establishes recurrence in the monitored cohort. A finding of absence requires contiguous, measured error-rate windows with all eligible statuses known throughout the requested interval. Empty windows, incomplete evidence and gaps leave the result unknown unless AMC observed an occurrence elsewhere in the interval. For a partial boundary window AMC reports a positive minimum when the last error falls inside the interval. An ambiguous count stays unknown. A deployment receipt and the identity of its exposed traffic are separately required to evaluate a production canary.
