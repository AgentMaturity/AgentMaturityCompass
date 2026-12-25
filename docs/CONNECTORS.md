# Outbound connectors

AMC can send event notifications to Slack, Microsoft Teams, an own web address, Jira Cloud, ServiceNow, Splunk HTTP Event Collector, and HTTPS JSON sinks. Use Jira and ServiceNow to open a record and add follow-up notes. Use Slack, Teams or an own web address for notifications, and Splunk or another HTTPS sink to collect security events.

## What leaves AMC

AMC builds each message from the event type, IDs, a SHA-256 digest when available, action class, status, severity, time, and a link to AMC. It applies redaction to the outgoing body. Prompts, tool arguments, file contents, free-text summaries, and secrets stay out of the body. The connector shares no additional content fields.

Tickets and cards are notifications. A recipient follows the link to review and decide an approval in AMC. Ticket edits, replies, comments, and status changes cannot approve an action in AMC. AMC reads only the record identifier from a successful ticket creation response to address later follow-ups.

## Add a connector

Run these steps from the AMC workspace in owner mode with the vault available.

1. If the workspace has no integration configuration, run `amc integrations init`. This command writes a template. A file with integrations of your own stays as it is, and the command ends with 1.
2. Store the credential under a vault key such as `integrations/ops-jira/credential`. The key must start with `integrations/<channel-id>/`. Store a JSON string with exactly two fields. Use `origin` for the destination's HTTPS origin without a trailing slash. Put the provider credential in `value`. For example, the top-level vault value for Jira holds `{"origin":"https://company.atlassian.net","value":"<base64 credential>"}`. Studio reserves these keys for Connections. Its generic secret routes refuse reads and writes under the channel namespace. Keep the credential out of shell arguments and logs.
3. Use `amc integrations add` with the destination, a vault reference under that channel's namespace, and the HTTPS address of AMC that reviewers use. Add `--event <name>` for each event to send. With no event options, AMC routes all supported connector events except `QUESTION_WAITING`, `SCHEDULE_ENDED` and `TEST_FAILED`. Name those three yourself. HTTPS uses port 443 unless the URL and signed `--port` specify the same alternative port.
4. The signed connector destination admits the public host when the workspace has no active compiled egress policy or applicable callback residency rule. An active compiled policy requires a matching egress allowlist entry. An applicable callback residency rule also requires an allowed, registered destination and path. AMC refuses non-public IP addresses and DNS answers even when an allowlist contains them. The egress kill switch can also block delivery.
5. In owner mode, inspect the request with `amc integrations test --channel <id> --dry-run`. The preview shows the method, body, application headers, and destination with credentials omitted. Ticket previews use a sample delivery ID. Slack, Teams and an own web address show the signed origin with a placeholder for the credential-bearing path and query. The preview sends nothing and needs no access to the vault credential.

If you upgrade an older connector configuration, move each credential into the channel's namespace, store its origin with it, update the reference in the configuration, and review and run `amc integrations sign`. Keep AMC's machine-local state outside the workspace. It tracks the signed connector configuration generation and refuses earlier generations or different bytes at the same generation.

### Jira Cloud

Create a Jira credential with permission to create issues and add comments in the chosen project. Store the Base64 encoding of `email:API-token` in the vault. Use the Jira Cloud origin, project key, and numeric issue type ID. AMC creates issues through REST v3 and adds a comment to the matching issue for follow-up events.

```sh
amc integrations add ops-jira --type jira --url https://company.atlassian.net \
  --project-key OPS --issue-type-id 10001 --secret-ref vault:integrations/ops-jira/credential \
  --link-base-url https://amc.example.com
```

### ServiceNow

Store an OAuth bearer token for a ServiceNow account with permission to create incidents and update their work notes. Use the instance origin. AMC creates records through the incident Table API and updates the matching record's `work_notes` field. Your ServiceNow workflow controls the incident record's status.

```sh
amc integrations add ops-snow --type servicenow --url https://company.service-now.com \
  --secret-ref vault:integrations/ops-snow/credential --link-base-url https://amc.example.com
```

### Slack, or a web address of your own

In AMC, open **Connections**, **Messages to people**. An owner at the computer that runs AMC chooses **Slack** or **Web address**, pastes the private address, ticks what may go there and reads the review before saving. **Send a test message** shows whether it works.

- **Slack:** AMC takes the address of an incoming webhook, `https://hooks.slack.com/services/...`. The page says where Slack makes one.
- **Web address:** AMC sends JSON to any address that begins with `https://` and is open to the internet. The field `text` holds one sentence. Beside it stand the event, the agent, the time and how it ended. For Discord, write `/slack` at the end of the webhook address. This was not tried with Discord itself.

The whole address is the secret. AMC keeps it in the key store and signs and shows only its host. With `POST /api/v1/a4/connections/channels` the change of `op` `add` takes `kind`: `slack`, `web` or `teams`.

In the terminal, store `{"origin":"https://hooks.slack.com","value":"<the whole address>"}` as in the steps above. Then:

```sh
amc integrations add team-slack --type slack --url https://hooks.slack.com \
  --secret-ref vault:integrations/team-slack/credential --event SCHEDULE_ENDED --event TEST_FAILED
```

### News about the work of one person

Such news goes out only after two ticks. An owner ticks it for a place under **Messages to people**. Then each person ticks it for themselves in **Settings**, **Sounds and messages**, **Send my news to Slack or a web address** (Pro), or, in a terminal whose computer account has the name of their AMC account, types `amc settings set messages.outside answers schedules`. Both are off at first. It needs an account. Only your own choice counts: when an organisation fixes this setting for the computer, AMC sends no such news, and the page says so.

| Event | When | The choice of the person |
|---|---|---|
| `ANSWER_READY` | An answer in a chat ended, or work in the background | `answers` |
| `QUESTION_WAITING` | An AI asked something, handed over a plan, or a step waits for a yes | `questions` |
| `SCHEDULE_ENDED` | A question by plan ended | `schedules` |
| `TEST_FAILED` | A test by plan did not pass or did not end. It goes to the owner who signed the plan | `tests` |

A message holds the agent, the time, how it ended and the number of the record. It never holds the name of the person, the name of the chat or a word of it. A private chat, a trial and an answer that you stopped yourself bring no news. Chats in the terminal bring none either; for one question there, use `amc ask --tell` ([Ask](ASK.md)). AMC looks once a minute while it runs. After a start it looks back 15 minutes at most. Quiet hours count only for the notices on your computer. Chats that a folder keeps in files or in a shared database bring no news.

### Microsoft Teams

To connect from Studio, sign in as the owner directly on the computer running AMC. Unlock the vault. Send a preview to `POST /api/v1/a4/connections/channels` with `action` set to `preview` and a `change` object. For `op` set to `add`, give the channel a new `id`, supply the workflow `address`, choose `events`, and set `test` to true or false. An empty list subscribes to nothing. An optional `linkBaseUrl` adds an HTTPS link to AMC. Studio accepts public Microsoft workflow addresses under `logic.azure.com` and `environment.api.powerplatform.com`. Send the address only in the preview body.

Check the files and warnings. Send `action` set to `apply` with the returned `reviewId` and `digest` within five minutes. A review works once. If the preview says `recover`, it covers an earlier interrupted save. Finish that review and start the new change again. A failed test leaves the channel saved. Acceptance means the destination accepted the request. Check Teams for the card.

Use `event` with an event name and `on` to change one subscription. Disabling or removing a channel cancels waiting deliveries and detaches its dedicated credential. Reconnect with a new ID. Disable the last channel to stop deliveries.

Studio checks for pending requests, project decisions, workspace stops and missed agent records on startup and every minute. Choose `APPROVAL_REQUEST_CREATED`, `PROJECT_WAITING`, `WORKSPACE_STOPPED` or `AGENT_QUIET`. Teams hears about a stop when AMC may send again. AMC sends the first waiting request for an agent and groups further requests from the same minute. If AMC cannot check delivery, open Approvals and check the agents. Ask an owner to check the channel settings and queue. The person still decides inside AMC.

`ANSWER_READY` also goes out when a question has ended that somebody asked with `amc ask --tell`. It holds the time, the agent, the end (`ANSWERED`, `STOPPED` or `FAILED`) and the number of the record.

For a manually configured channel, use the terminal steps below.

Create a Teams workflow that receives webhook requests and posts an Adaptive Card to the chosen channel. Store the entire webhook URL in the vault envelope's `value` field, including any query parameters. Give AMC the URL origin in the signed configuration. It must match the scheme, hostname, and port of the vault URL.

```sh
amc integrations add ops-teams --type teams --url https://workflow.example.com \
  --secret-ref vault:integrations/ops-teams/credential --link-base-url https://amc.example.com
```

### Splunk and HTTPS JSON

For Splunk, enable HTTP Event Collector and store its token in the vault. Give AMC the collector's HTTPS origin and port. AMC sends to `/services/collector/event`.

```sh
amc integrations add security-splunk --type splunk_hec --url https://splunk.example.com:8088 \
  --port 8088 --secret-ref vault:integrations/security-splunk/credential --link-base-url https://amc.example.com
```

For another collector, configure an HTTPS endpoint that accepts JSON and a bearer token. Store that token in the vault. Set the sink URL to the full credential-free endpoint path.

```sh
amc integrations add security-json --type https_json --url https://siem.example.com/events \
  --secret-ref vault:integrations/security-json/credential --link-base-url https://amc.example.com
```

## Events and delivery

Connector channels receive automatic notifications only from events AMC derives from its own committed records.

The existing approval notification path supplies requested and decided events for callers that use it. Cancellation, expiry and consumption follow the same ticket as the initial request. Route both the initial and follow-up notifications to the connector so AMC can find that ticket.

Incident open and close transitions, native guard denials, failed native verification checks and native update-policy refusals enqueue notifications when the corresponding signed source event is committed. Generic and Slack webhooks do not hear of these by themselves, with one exception: a failed check of the records, and its end, go to every webhook that is routed for `INCIDENT_CREATED` and `INCIDENT_CLOSED` ([A check of the records failed](TROUBLESHOOTING.md#a-check-of-the-records-failed)). Studio passport verification and the explicit `amc incidents alert` command remain available.

Manual dispatch and test of a connector require owner mode. The existing generic and Slack webhooks keep their command and signed configuration behavior. Studio drains pending connector deliveries and retries failures. Keep Studio running to send queued source notifications.

AMC verifies TLS certificates and does not follow redirects. TLS uses the default root list without extra environment-provided CAs. To trust an organisation CA, place its public CA certificate PEM in the connector's `ca` field in signed YAML and run `amc integrations sign` after review.

The queue holds the redacted event metadata needed to retry. The `integration_connector_attempts` table in `.amc/integration-delivery.sqlite` stores signed records of the request digest and result. Each queued notification uses the same delivery ID in its retries. Jira stores the ID in a label on creation. ServiceNow stores it in the incident's correlation ID. Ticket follow-up text also contains the delivery ID.

A successful ticket creation counts as delivered even when the response lacks a usable ticket identifier. AMC records the delivered-without-resource result and skips follow-up notifications for which it has no authenticated ticket key. The skipped delivery records its reason in the dead-letter store. Repeated delivery failures also go to that store. Losing the vendor acknowledgement can still lead to a duplicate ticket.

Use `amc integrations list` to see connectors and their assigned events. Use `amc integrations remove <id>` to remove a connector and its routes. If it is the only channel in the configuration, disable it and run `amc integrations sign`. Use `amc integrations status` to inspect queue health, and `amc integrations export-journal --out <file>` to export delivery receipts and dead letters.

The adapter tests use vendor documentation and injected responses. They made no live vendor calls. Provider account permissions, custom fields, workflow settings, and collector ingestion still need confirmation in your deployment.
