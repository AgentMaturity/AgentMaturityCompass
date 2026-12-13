# DASHBOARD

Use the [Compass Console](CONSOLE.md) to work with AMC. Run `amc dashboard open` to open the console on this computer. It reuses a running local Studio or starts a foreground console on port 3210. Use `--no-open` to print the address and `--port` to start a separate foreground console. Sign in with your workspace account.

## Compatibility decision and feature parity

The older static report remains available for offline viewing. Its templates now live in the private archive package under `src/dashboard/archive`. The build still includes them for existing report consumers. Keep the two old console addresses as redirects. Existing bookmarks to Dashboard lead to Home, and Score leads to My agent.

| Previous report | Where to look in the console |
| --- | --- |
| Studio, gateway and service status | Home and Maintenance |
| Agent score, evidence gaps and levels | My agent and Records |
| Targets and comparisons | Target levels |
| Assurance and benchmarks | Assurance and Benchmarks |
| Runs and proof details | Live runs and Records |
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
