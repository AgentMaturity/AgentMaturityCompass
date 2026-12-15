# Where value metrics come from

Use made-up values while setting up a workspace. A value report can help you compare work over time. It cannot establish savings or regulatory compliance by itself.

## Measurements from AMC

AMC checks the ledger before using events as observations. An agent report uses the identity from the session opening or an explicit agent tag on a signed event. A node report uses its own node tag. Untagged activity cannot be credited to a particular agent.

* **Cost** uses reported USD amounts. Token estimates and spending limits are separate. When a response lacks a charge, the collector leaves the total unknown.
* **Cycle time** requires a recorded measure of the work, such as the time taken to review a pull request. Starting and closing a model session cannot establish it.
* **Build outcomes and findings** need matching events. No records means there is no measurement.

An `OBSERVED` record describes what AMC saw. A provider's usage report may still differ from the final invoice.

## Compare two periods

AMC reads the original receipts for each period. Refreshing a report does not create another purchase or another completed task. One event at a period boundary belongs to the newer period. If any applicable response has no measured cost, AMC leaves the observed cost for that period unknown. Imported cost figures remain separate self-reports in the history. An older gateway response with no record of where its usage came from cannot establish a cost. When a provider only reports tokens, a price estimate can help plan spending. It cannot establish the charge.

For other metrics the policy can accept self-reports when there are no direct measurements for that metric in the period. The default contract excludes self-reports from economic value. A demo or a signed import never becomes an observed measurement just because the recorder signed it.

The signed snapshot includes fingerprints of the policy, contract and selected events. A regression alert requires an earlier successful snapshot of the same duration for that scope under the same rules with matching metric and evidence coverage, plus enough evidence for the current result. A result from before these fingerprints were recorded cannot start a comparison.

## Numbers supplied by your system

In single-workspace Studio, use `POST /value/ingest/webhook`. On a workspace host, use `POST /w/:workspaceId/value/ingest/webhook` and replace `:workspaceId` with the selected workspace ID.

On a workspace host, use an OWNER or OPERATOR session for that workspace. A webhook token alone cannot open a hosted workspace. The router removes the client admin header before it forwards the request.

Single-workspace Studio accepts an authorized OWNER or OPERATOR session, an admin token in `x-amc-admin-token` or the dedicated vault-backed token in `x-amc-webhook-token`. The last token is stored at `value/webhook/token`. Keep tokens out of URLs and request bodies. Studio checks the shared token with a timing-safe comparison. The token is not an HMAC request signature. It cannot prove that the request body is unchanged.

Use numeric values and the supported categories. Exclude prompts, model output, emails, URLs, paths and secrets. Unauthenticated requests receive HTTP 401.

## Numbers supplied in a file

Provide a CSV file with `ts,value` columns and numeric rows. For example, to import cycle times for one agent, run

```bash
amc value import --csv ./kpi.csv --scope agent --id agent-1 --kpi cycle_time_hours
```

Both CSV and webhook measurements are `SELF_REPORTED`. Authentication establishes access to submit them. AMC does not upgrade these values to `ATTESTED` when it signs the stored files. Evidence gates restrict the strength of claims that depend on them.

## Check the record

Run `amc value verify` in the workspace. Each month's records and checksum have detached signatures. A signed inventory in `.amc/value/events/manifest.json` binds the set of months and their hashes. Verification also checks the policy, contracts, scheduler, saved snapshots and reports. The local signatures identify the recording authority. Verification of the actual business result needs separate evidence.

If a month, inventory or signature is missing or changed, stop using those results. Keep a protected copy and restore the complete signed records from a trusted backup. Older checksum-only records cannot be promoted to signed observations. To start with historical numbers, review the source figures and import them as self-reported data into a fresh workspace. Keep an independent dated copy of the signed inventory to detect a whole-store rollback.

An import can leave a partial result when signing or transparency logging fails. Check the recorded paths and run verification before retrying, so you do not count an entry twice.
