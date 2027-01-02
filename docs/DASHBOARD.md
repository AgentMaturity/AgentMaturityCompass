# AMC and the offline dashboard

Run `amc dashboard open` to open [Home in AMC](CONSOLE.md) on this computer. AMC reuses a running local Studio or starts a temporary server on port 3210. Use `--no-open` to print the address without opening it. Use `--port` for a separate server.

For a first local account, run `amc account` in your terminal, in the folder of the workspace. It offers to start AMC and opens a private link. In the browser, **Keep my work** shows this command. If people already sign in here, ask an owner to add you.

## Find a record or make a case file

Open **Evidence**. Search by name, time or word. The search looks through all records of today, and **Refused** shows only the steps that AMC refused. Read **How strong is a record?** to see who reported the action. In **Pro**, open **Look closer at one agent**. Select the agent and choose **Save its records as CSV** or **Save its records as JSON**. In the terminal, use `amc evidence export --agent <agentId> --format csv --out records.csv`.

For a signed report, sign in as an owner on the computer running AMC. Choose **Make a case file**. Select an agent or the workspace and choose **Look at it first**. Check the names and missing records. Tick **I read what goes out**, then choose **Make the file**. AMC reads the records again when it saves. Read the saved file and choose **Check it again** to check its seal. The seal alone cannot tell you whether the agent was right.

In a terminal, use `amc audit binder create --scope agent --id <agentId> --out case.amcaudit`. For outside sharing, choose **Ask to send it outside** after review. Two other people must agree, including an owner. AMC sends no email. See [Case files](CONSOLE.md#case-files).

## Compatibility decision and feature parity

The older static report remains available for offline viewing. Its templates now live in the private archive package under `src/dashboard/archive`. The build still includes them for existing report consumers. Existing bookmarks to Dashboard lead to Home, and Score leads to My agent.

| Previous report | Where to look in the console |
| --- | --- |
| Studio, gateway and service status | Home and Maintenance |
| Agent score, evidence gaps and levels | My agent and Evidence |
| Targets and comparisons | Target levels |
| Assurance and benchmarks | Assurance and Benchmarks |
| Runs and proof details | Live runs and Evidence |
| Offline charts, the QR handoff and the education view | Keep the offline report for these presentations |

The remaining sections cover the legacy offline report.

## Build

```bash
amc dashboard build --agent <agentId> --out .amc/agents/<agentId>/dashboard
```

Generated files:
- `index.html`
- `app.js`
- `styles.css`
- `data.json`
- `evidenceIndex.json`
- `components/*.js`

## Serve

```bash
amc dashboard serve --agent <agentId> --port 4173
```

## What It Shows

- Studio Home (gateway/proxy/studio/vault status)
- QR tile for dashboard URL (mobile handoff)
- overall score + IntegrityIndex + trust label
- 5-layer radar
- current-vs-target heatmap over the default diagnostic question bank
- trend timeline across recent runs
- assurance pack summary
- failure-risk indices
- evidence gap list
- per-question detail (cap reasons, evidence IDs)
- Education → Ownership → Commitment view

Studio Home data comes from `.amc/studio/state.json` plus fleet/ledger summaries and includes:
- current service status
- vault lock state
- per-agent summary rows (score/trust/last provider/model)

## E/O/C Flow Commands

```bash
amc learn --agent <agentId> --question AMC-2.5
amc own --agent <agentId> --target default
amc commit --agent <agentId> --target default --days 14 --out .amc/agents/<agentId>/commitments/plan.md
```

These commands emit signed audit evidence:
- `EDUCATION_VIEWED`
- `OWNERSHIP_ASSIGNED`
- `COMMITMENT_CREATED`
