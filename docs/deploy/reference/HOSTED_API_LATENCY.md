# Hosted API latency budget

This budget covers the standalone hosted API. `POST /api/quickscore` computes a self-reported assessment capped at L1. `GET /api/badge/:agentId` returns HTTP 404 and explains that there is no published evidence-backed score.

## Proposed warm local budget

Use these per-route limits for the 10- and 50-client direct-Node scenarios below. Compare each of three trials to both limits and report unexpected responses separately. The targets round up from the worst observed warm tails at 50 clients to leave headroom for run-to-run variation.

| Route | p95 limit | p99 limit |
| --- | ---: | ---: |
| `GET /api/health` | 10 ms | 25 ms |
| `POST /api/quickscore` | 20 ms | 35 ms |
| `GET /api/badge/:agentId` | 12 ms | 25 ms |

## Historical baseline

The old badge endpoint returned an SVG. Its timings below cannot establish latency for the current JSON refusal.

AMC source `380e4bcdc`, Ubuntu x86-64, Node 22.23.5, four Intel Xeon vCPUs; the API and benchmark client were pinned to different cores. The table reports the median of three trials, with the observed range for each tail percentile. All 4,318,157 measured responses were HTTP 200; there were no warmup errors.

| Route | Clients | p50 (ms) | p95 (ms), range | p99 (ms), range | Successful req/s | Request / response bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Health | 10 | 0.493 | 1.150 (1.002–1.222) | 1.925 (1.788–2.630) | 14,944 | 0 / 325 |
| Health | 50 | 2.806 | 5.530 (5.153–5.894) | 12.952 (6.558–13.115) | 14,984 | 0 / 325 |
| QuickScore | 10 | 0.566 | 1.542 (1.310–3.254) | 2.390 (2.136–7.651) | 12,640 | 89 / 721 |
| QuickScore | 50 | 5.747 | 10.174 (8.831–10.953) | 16.876 (14.057–20.431) | 8,299 | 89 / 721 |
| Placeholder badge | 10 | 0.815 | 1.662 (1.634–1.688) | 2.355 (2.062–2.413) | 11,416 | 0 / 775 |
| Placeholder badge | 50 | 4.854 | 6.672 (6.455–7.705) | 12.763 (9.978–13.222) | 10,574 | 0 / 775 |

## What the profiles showed

QuickScore was the slowest warm route at 50 clients. In a separate Node CPU profile, socket writes accounted for roughly 17% of non-idle samples. The score calculation itself accounted for roughly 10%; JSON response serialization and request-body processing also contributed. The scoring path is in-memory and does not query a database.

Most application-specific warm health work came from copying the assurance pack catalog just to count it (roughly 12% of non-idle samples). The compiled-module filesystem walk occurs on the first health request only, then uses a process-level cache. One first-request loopback probe under the profiler took 29 ms; that single observation is not a cold-start budget.

### QuickScore optimization trial

An experiment replaced the per-answer dimension scan and prefix split with a precomputed prefix map. The table reports medians from a separate A/B run of three trials per variant and concurrency, interleaved with a fresh server per trial. Neither variant had errors; the payload sizes were unchanged.

| Clients | Variant | p50 (ms) | p95 (ms) | p99 (ms) | Successful req/s |
| ---: | --- | ---: | ---: | ---: | ---: |
| 10 | Baseline | 0.562 | 1.544 | 2.226 | 13,063 |
| 10 | Prefix map | 0.665 | 1.665 | 2.511 | 12,253 |
| 50 | Baseline | 3.049 | 7.279 | 11.477 | 13,282 |
| 50 | Prefix map | 2.900 | 6.668 | 9.708 | 14,634 |

The candidate improved the 50-client medians but lost one of the three matched comparisons there and worsened the 10-client medians. The 50-client p95 and p99 ranges overlapped, so the change was not retained.

## Reproduce the local benchmark

From the repository root on an isolated Linux machine with Node 22, pnpm, and two available CPU cores:

```sh
pnpm install --frozen-lockfile
pnpm run build
NODE_ENV=production PORT=3220 taskset -c 0 node dist/standalone-api.js
```

From another terminal on the same machine:

```sh
taskset -c 1 node scripts/standalone-api-bench.mjs > hosted-api-bench.jsonl
```

Use available CPU IDs in place of 0 and 1 if needed. Start a fresh server for each invocation to clear rate-limit state. Leave platform and trusted-proxy environment variables unset for this direct Node test. Do not expose this benchmark instance publicly.

The script runs each route at 10 and 50 concurrent clients, with a 3-second warmup and three 20-second measurement windows per concurrency. Each client sends one request at a time over HTTP/1.1 keep-alive. QuickScore uses the documented request shape, with one answer per dimension. The POST clients use different Linux loopback source addresses, rotating after 100 requests per address so the existing 120/minute per-client limiter stays on without dominating the measurement. This measures many valid clients, not how much traffic a single user or a shared proxy bucket can send.

Latency spans request dispatch through complete response-body receipt. Percentiles and RPS count HTTP 200 for health and QuickScore and HTTP 404 for the unpublished badge. The initial badge probe checks the JSON explanation. The error rate includes unexpected statuses and transport failures. Sizes are body bytes, excluding HTTP headers. The first route probe is outside the warmed measurement.

## Deployment interpretation

These measurements exercise the compiled Node entry used by the Docker `api` target. The repo's Railway config runs `npm run api:start` (the TypeScript entry via `tsx`); Vercel serves the same handler using `@vercel/node`. Neither platform was exercised. The local numbers omit TLS, proxying, remote network time and platform cold starts; they are not a public service SLO or proof of deployment readiness.

After authorized deployment, measure end-to-end from a representative client at realistic admitted load, track cold requests separately, and compare with the local budget alongside status and error counts. Keep customer rate limits intact; do not interpret a quick rate-limit response as fast scoring.
