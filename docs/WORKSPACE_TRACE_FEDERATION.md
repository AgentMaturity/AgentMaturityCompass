# Read traces and metrics across workspaces

## Search running Studio servers

Save one private JSON connection profile per Studio origin. Set the file mode to 0600. Use a tracked session with a current grant for the selected agent and project. Each profile contains the following fields.

```json
{
  "baseUrl": "https://studio.example.org",
  "workspaceId": "east",
  "projectId": "support",
  "agentId": "assistant",
  "sessionToken": "REPLACE_WITH_SESSION"
}
```

```sh
amc trace search-workspaces east.json west.json --from "$START_MS" --until "$END_MS" --max-pages 4
```

Use an observed-time interval in epoch milliseconds. The start is inclusive and the end is exclusive. Undated spans fall outside the interval. Optional filters include trace ID, kind and status. The returned identifiers, digests and timestamps identify each selected source, including when two workspaces have identical trace IDs. Each connection must return its configured workspace identity over HTTPS or loopback HTTP. The reader checks access again after collecting all pages. The budget is 25 receipts per page, up to 25 pages per source, across one to eight workspaces. An exhausted budget withholds the combined rows. Shorten the interval or increase the page allowance to complete the search.

## Compare saved metrics

A dashboard manifest uses canonical absolute paths to mounted workspace roots and private local session files. Create a metric revision in each source first. Match the operation, span filter, grouping, eligible traffic, observation window and minimum denominator across revisions.

```json
{
  "schema": "amc.workspace-metric-dashboard/v1",
  "maxReceiptsPerSource": 300,
  "sources": [
    {
      "workspace": "/srv/workspaces/east",
      "workspaceId": "east",
      "projectId": "support",
      "agentId": "assistant",
      "sessionFile": "/run/secrets/east-session",
      "revision": "REPLACE_WITH_64_HEX_DIGEST"
    }
  ]
}
```

```sh
amc trace metric dashboard dashboard.json --end "$END_MS"
amc trace metric dashboard dashboard.json --end "$END_MS" --html > metric-table.html
```

Each workspace supplies an independently verified SQLite snapshot ending at the same receipt-time cutoff. The common value weights each measured span equally. An unavailable receipt or an insufficient source denominator suppresses the pooled value. Empty sources preserve their own zero denominators. The per-source rows include the policy revision, evidence digest and actual coverage. The report digest identifies the complete result. Opening the HTML displays a static aggregate table. Each source scan accepts at most 4,096 candidate receipts and 16,384 ledger rows.

Start the search in the initiating AMC workspace. Its network-tool residency and emergency-stop rules are checked before each page and final access probe.

Add `--parents` to show source-confirmed parent references within a lease. A matching trace and span ID from another authorized lease or workspace appears as a cross-scope candidate. A candidate does not establish causality. Repeated identifiers, cycles, and parents outside the selected interval have distinct states. The combined view uses only rows returned by the authorized query.
