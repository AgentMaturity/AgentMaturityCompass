# Outbound connectors

AMC can send event notifications to Jira Cloud, ServiceNow, Microsoft Teams, Splunk HTTP Event Collector, and HTTPS JSON sinks. Use Jira and ServiceNow to open a record and add follow-up notes. Use Teams for notifications, and Splunk or another HTTPS sink to collect security events.

## What leaves AMC

AMC builds each message from the event type, IDs, a SHA-256 digest when available, action class, status, severity, time, and a link to AMC. It applies redaction to the outgoing body. Prompts, tool arguments, file contents, free-text summaries, and secrets stay out of the body. The connector shares no additional content fields.

Tickets and cards are notifications. A recipient follows the link to review and decide an approval in AMC. Ticket edits, replies, comments, and status changes cannot approve an action in AMC. AMC reads only the record identifier from a successful ticket creation response to address later follow-ups.

## Add a connector

Run these steps from the AMC workspace in owner mode with the vault available.

1. If the workspace has no integration configuration, run `amc integrations init`. This command writes a template, so skip it when the workspace already has integrations.
2. Add the provider credential to the workspace vault under a key such as `integrations/ops-jira`. An authorized Studio API client can send `POST /api/v1/vault/secret/set` with the `key` and `value` in a JSON body over its trusted connection. Keep the value out of shell arguments and logs. Use `vault:integrations/ops-jira` as the reference when adding the connector.
3. Use `amc integrations add` with the destination, vault reference, and the HTTPS address of AMC that reviewers use. Add `--event <name>` for each event to send. With no event options, AMC routes all supported connector events.
4. Allow the destination under your workspace's network policy. If your workspace has a compiled egress allowlist, include the destination host. If your workspace has a data residency rule for callbacks, register and allow the destination and path under that rule.
5. Inspect the request with `amc integrations test --channel <id> --dry-run`. The preview shows the method, body, application headers, and destination with credentials omitted. Teams shows only the signed origin and a placeholder for the webhook path and query. The preview sends nothing and needs no access to the vault credential.

### Jira Cloud

Create a Jira credential with permission to create issues and add comments in the chosen project. Store the Base64 encoding of `email:API-token` in the vault. Use the Jira Cloud origin, project key, and numeric issue type ID. AMC creates issues through REST v3 and adds a comment to the matching issue for follow-up events.

```sh
amc integrations add ops-jira --type jira --url https://company.atlassian.net \
  --project-key OPS --issue-type-id 10001 --secret-ref vault:integrations/ops-jira \
  --link-base-url https://amc.example.com
```

### ServiceNow

Store an OAuth bearer token for a ServiceNow account with permission to create incidents and update their work notes. Use the instance origin. AMC creates records through the incident Table API and updates the matching record's `work_notes` field. Your ServiceNow workflow controls the incident record's status.

```sh
amc integrations add ops-snow --type servicenow --url https://company.service-now.com \
  --secret-ref vault:integrations/ops-snow --link-base-url https://amc.example.com
```

### Microsoft Teams

Create a Teams workflow that receives webhook requests and posts an Adaptive Card to the chosen channel. Store the entire webhook URL in the vault, including any query parameters. Give AMC only the URL origin in the signed configuration. It must match the scheme, hostname, and port of the vault URL.

```sh
amc integrations add ops-teams --type teams --url https://workflow.example.com \
  --secret-ref vault:integrations/ops-teams --link-base-url https://amc.example.com
```

### Splunk and HTTPS JSON

For Splunk, enable HTTP Event Collector and store its token in the vault. Give AMC the collector's HTTPS origin and port. AMC sends to `/services/collector/event`.

```sh
amc integrations add security-splunk --type splunk_hec --url https://splunk.example.com:8088 \
  --secret-ref vault:integrations/security-splunk --link-base-url https://amc.example.com
```

For another collector, configure an HTTPS endpoint that accepts JSON and a bearer token. Store that token in the vault. Set the sink URL to the full credential-free endpoint path.

```sh
amc integrations add security-json --type https_json --url https://siem.example.com/events \
  --secret-ref vault:integrations/security-json --link-base-url https://amc.example.com
```

## Events and delivery

The existing approval notification path supplies `APPROVAL_REQUEST_CREATED`, `APPROVAL_DECISION_RECORDED`, `APPROVAL_QUORUM_MET` and `APPROVAL_DENIED` for callers that use it. When you route a Jira or ServiceNow follow-up, also route the matching initial notification so AMC can find the remote record later.

Studio's passport verification route supplies `PASSPORT_VERIFICATION_FAILED`. `amc incidents alert` explicitly supplies `INCIDENT_CREATED`. To attach a later notification to the same incident record, pass the real AMC incident ID as `incidentId` in the alert's `--details` JSON. The actual incident lifecycle and the native guard, verification, and update-policy paths require additional producer wiring. Configuring a route for `INCIDENT_CLOSED`, `GUARD_DENIED`, `VERIFICATION_FAILED`, or `UPDATE_POLICY_REFUSED` does not create that event at its source.

Studio drains pending deliveries and retries failures. Keep Studio running to deliver queued approval notifications. AMC uses HTTPS with certificate verification and does not follow redirects. Non-public addresses are refused unless the existing egress allowlist explicitly permits the address.

The queue holds the redacted event metadata needed to retry. The `integration_connector_attempts` table in `.amc/integration-delivery.sqlite` stores signed records of the request digest and result for each attempt. Repeated failures go to dead letters, the store for deliveries that have reached their retry limit. A ticket service might create a record before its acknowledgement is lost. Retrying after that ambiguous result can create a duplicate ticket.

Use `amc integrations list` to see connectors and their assigned events. Use `amc integrations remove <id>` to remove a connector and its routes. If it is the only channel in the configuration, disable it and run `amc integrations sign`. Use `amc integrations status` to inspect queue health, and `amc integrations export-journal --out <file>` to export delivery receipts and dead letters.

The adapter tests use vendor documentation and injected responses. They made no live vendor calls. Provider account permissions, custom fields, workflow settings, and collector ingestion still need confirmation in your deployment.
