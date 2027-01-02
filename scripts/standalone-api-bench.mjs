import { Agent, request } from "node:http";
import { createHistogram, performance } from "node:perf_hooks";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  port: { type: "string", default: "3220" },
  seconds: { type: "string", default: "20" },
  warmup: { type: "string", default: "3" },
  trials: { type: "string", default: "3" },
  route: { type: "string", multiple: true },
  concurrency: { type: "string", multiple: true },
} });
const cases = {
  health: { path: "/api/health", method: "GET", body: "" },
  quickscore: {
    path: "/api/quickscore", method: "POST", body: JSON.stringify({
      agentId: "bench-agent", responses: { "SO-01": 3, "SK-02": 4, "RS-01": 2, "LA-01": 3, "CA-01": 4 },
    }),
  },
  badge: { path: "/api/badge/bench-agent", method: "GET", body: "", expectedStatus: 404 },
};
const routes = values.route ?? Object.keys(cases);
const concurrency = (values.concurrency ?? ["10", "50"]).map(Number);
const [port, seconds, warmup, trials] = [values.port, values.seconds, values.warmup, values.trials].map(Number);
if (![port, seconds, warmup, trials, ...concurrency].every(n => Number.isSafeInteger(n) && n > 0) ||
    port > 65535 || routes.some(route => !Object.hasOwn(cases, route))) {
  throw new Error("Use positive integers and routes health, quickscore or badge");
}

let nextClient = 1;
function localClientAddress() {
  // Linux routes 127/8 locally. Use real loopback peers, not a trusted proxy header.
  const n = nextClient++;
  if (n >= 0xff_ffff) throw new Error("Ran out of loopback client addresses");
  return `127.${n >>> 16}.${(n >>> 8) & 255}.${n & 255}`;
}

function send({ path, method, body }, agent, localAddress) {
  return new Promise(resolve => {
    const start = process.hrtime.bigint();
    const req = request({
      host: "127.0.0.1", port, path, method, agent, localAddress,
      headers: body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : undefined,
    }, res => {
      let bytes = 0;
      res.on("data", chunk => { bytes += chunk.length; });
      res.on("error", () => resolve({ status: "transport" }));
      res.on("end", () => resolve({ status: res.statusCode, bytes, ns: Number(process.hrtime.bigint() - start) }));
    });
    req.on("error", () => resolve({ status: "transport" }));
    req.setTimeout(5000, () => req.destroy());
    req.end(body || undefined);
  });
}

async function measure(apiCase, clients, duration) {
  const hist = createHistogram({ figures: 3 });
  const statusCounts = {};
  let responseBytes = 0;
  let total = 0;
  const began = performance.now();
  const deadline = began + duration * 1000;
  await Promise.all(Array.from({ length: clients }, async () => {
    let agent = new Agent({ keepAlive: true, maxSockets: 1 });
    let localAddress = apiCase.body ? localClientAddress() : undefined;
    try {
      for (let sent = 0; performance.now() < deadline; sent++) {
        if (apiCase.body && sent > 0 && sent % 100 === 0) {
          agent.destroy();
          agent = new Agent({ keepAlive: true, maxSockets: 1 });
          localAddress = localClientAddress();
        }
        const result = await send(apiCase, agent, localAddress);
        total++;
        statusCounts[result.status] = (statusCounts[result.status] ?? 0) + 1;
        if (result.status !== (apiCase.expectedStatus ?? 200)) continue;
        responseBytes += result.bytes;
        hist.record(result.ns);
      }
    } finally {
      agent.destroy();
    }
  }));
  const elapsed = (performance.now() - began) / 1000;
  const ms = p => hist.count ? Number((hist.percentile(p) / 1e6).toFixed(3)) : null;
  return {
    requests: total, rps: Math.round(hist.count / elapsed), errorRate: total ? (total - hist.count) / total : 1, statusCounts,
    p50Ms: ms(50), p95Ms: ms(95), p99Ms: ms(99), requestBodyBytes: Buffer.byteLength(apiCase.body),
    meanResponseBodyBytes: hist.count ? Math.round(responseBytes / hist.count) : null,
  };
}

let failed = false;
for (const route of routes) {
  const apiCase = cases[route];
  const probeAgent = new Agent({ keepAlive: true });
  try {
    const probe = await send(apiCase, probeAgent, apiCase.body ? localClientAddress() : undefined);
    if (probe.status !== (apiCase.expectedStatus ?? 200)) throw new Error(`${apiCase.method} ${apiCase.path}: probe returned ${probe.status}`);
    if (route === "badge") {
      // A missing route can also return 404. Confirm the API's refusal before counting it.
      const response = await fetch(`http://127.0.0.1:${port}${apiCase.path}`, { redirect: "error", signal: AbortSignal.timeout(5000) });
      if (response.status !== 404 || !/no published evidence-backed score/i.test((await response.json()).error)) {
        throw new Error("The badge route must explain why a score is unavailable");
      }
    }
  } finally {
    probeAgent.destroy();
  }
  for (const clients of concurrency) {
    for (let trial = 1; trial <= trials; trial++) {
      const warmed = await measure(apiCase, clients, warmup);
      const result = await measure(apiCase, clients, seconds);
      console.log(JSON.stringify({ route, clients, trial, seconds, warmupErrors: warmed.errorRate, ...result }));
      failed ||= warmed.errorRate !== 0 || result.errorRate !== 0;
    }
  }
}
if (failed) process.exitCode = 1;
