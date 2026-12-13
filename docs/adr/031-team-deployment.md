# 031. Team deployment by signed exchange

**Status** Proposed for local use, 13 December 2026. Production hosting remains undecided.

## Decision for the prototype

Use one local workspace and signing identity per writer. Share a signed evidence bundle and verify it against keys agreed outside the bundle. Keep received files separate from the recipient's ledger. Updates are new snapshots. No writer can change another writer's history through this exchange. There is no automatic reconciliation of concurrent edits to the same resource.

The alternative is a shared Postgres service with a server-side writer. It adds database operation, migration, identity, tenant isolation, backups, monitoring and on-call work. A scan of literal table declarations in TypeScript outside the Postgres implementation found 67 distinct table names. The mirror registry listed 17, leaving 50 names outside the mirror. This is a source inventory. It can count local-only tables and miss dynamically generated tables. It is not an estimate of how many migrations to ship.

### Transport decision for the local deployment

Keep the AMC MCP server on stdio only for this deployment. The measured exchange uses files and separate signing identities. It does not require a remotely hosted tool server. Revisit the transport when a deployment requires a remote client and a service operator can qualify authorization, isolation and recovery. This leaves production hosting undecided.

## Local measurement

Run `pnpm run build` then `AMC_TEAM_EXCHANGE=1 AMC_TEAM_REPORT=/path/to/new.json pnpm exec vitest run tests/qualification/teamExchange.test.ts`. The test runs two Node processes with different vaults, monitors, checkpoint roots and homes. Their write windows overlapped for 2.89 seconds. After the exchange both bundles verified with the expected keys and both failed with the other key.

Each workload models one synthetic day in each workspace. The row count is measured after loading that day. Actual customer volume is unknown. Bytes per row use SQLite page growth including indexes, excluding external payloads, snapshots and transient WAL files.

| Profile | Inline bytes per action | Rows per workspace per simulated day | Bytes per row across both writers |
|---|---:|---:|---:|
| Brief | 64 | 100 | 860 |
| Interactive | 512 | 250 | 2,359–2,376 |
| Verbose | 2,048 | 500 | 4,866–4,874 |

At the measured upper end, a verbose day adds about 2.44 MB to one local database. Exchange adds each snapshot's full compressed size per recipient. A central server would retain at least the writers' combined records and add replicas, indexes and backups. The prototype measures neither server throughput nor hosting fees.

## Boundaries

Keep agents and records under the operator's control. Use a separate process and workspace per tenant if a shared service is evaluated. Per-resource permission rules for people are outside this prototype. Revisit them before sharing a writable store. Reconsider vendor attestations if a hosted offer is chosen. Prefer local exchange while teams can tolerate snapshot delivery. Reopen the decision if teams require concurrent editing, centrally enforced revocation or continuous shared views.
