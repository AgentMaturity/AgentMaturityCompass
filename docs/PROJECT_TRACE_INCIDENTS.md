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

## Deliver a verified notice to an HTTPS receiver

A workspace owner first provisions an enabled `https_json` connector through `amc integrations add`, with a public HTTPS destination and an origin-bound vault credential. The owner-mode workspace, signed integration configuration and current egress policy apply to each send. The receiver must support deduplication using the `x-amc-webhook-delivery-id` header.

```sh
amc trace incident configure-provider <monitor> --agent default --project support --channel operations-https --session-token-file <owner-session>
amc trace incident deliver <monitor> --agent default --project support --breach-end <ms> --transition breach --session-token-file <operator-session>
amc trace incident deliver <monitor> --agent default --project support --breach-end <ms> --transition breach --provider --session-token-file <operator-session>
```

The first delivery writes the local outbox. The provider command reopens those exact bytes against the signed local receipt and records an attempt before sending. A 2xx response is an HTTP acknowledgment. A negative HTTP response records its status. A missing acknowledgment or interrupted attempt stays unconfirmed. A repeated command reads the last disposition. After checking the receiver, an operator can request `--provider --retry` to use the same delivery ID. Receiver-side deduplication is required if a response was lost. Acknowledged notices are never resent by this command. Redirects are not followed. A changed connector revision requires a fresh owner binding. Use `configure-provider --disable` to stop external delivery.

## Distinguish reported causes of similar errors

Issue a project observation lease with `amc observe otel-setup lease-file --error-categories` and the usual scope and output options. On an error span, set exactly one string attribute named `amc.error.category` to `timeout`, `throttled`, `authentication`, `invalid_input`, `unavailable` or `invalid_output`. The categories are producer reports. A missing, duplicated or unrecognized value uses the existing unclassified fingerprint for that span kind. The original lease format continues to omit cause information. Raw error messages and exception details stay outside the projection.

The metric page and issue list distinguish category-specific groups and retain the signed source links. Replaying a receipt preserves its count. A change in category for the same scoped span identity is a conflicting observation and suppresses the affected metric.

The first owner binding checkpoints the incident action chain against an independent host journal. Each subsequent action advances that checkpoint, including silences, attempts and disabling delivery. Back up the workspace and its host control checkpoints together. After an interrupted write, the next incident mutation verifies the staged bytes against the committed checkpoint and completes publication. A mismatched restore stops delivery. Historical local-only outboxes remain readable. On a restored historical chain that already contains provider actions without a checkpoint, configure a fresh monitor and bind it explicitly.
