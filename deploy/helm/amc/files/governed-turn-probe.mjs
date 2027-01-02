#!/usr/bin/env node
// Post-deploy governed-turn probe. Liveness and readiness are necessary but not
// sufficient: this logs in as a dedicated operator, runs one stub-provider native
// task with tools "none" through /api/v1/native-tasks, waits for the turn to
// finish and asks Studio to verify the recorded evidence. Only a closed task
// whose verification is externally-anchored (the pinned monitor key admitted it) counts as "verified". Studio's
// "anchored-prefix" (the task's session sealed, a running gateway's session named as unfinalized) is reported
// as the separate status "verified-prefix", never as "verified".
//
//   node governed-turn-probe.mjs --base-url http://amc-amc:3212 \
//     --username-file /run/secrets/amc_probe_username --password-file /run/secrets/amc_probe_password \
//     [--pairing-code-file <path>] [--agent-id default] [--ready-timeout-ms 0] [--timeout-ms 120000] [--out receipt.json]
//
// A workspace in LAN mode (the image and chart default) refuses login until the
// client claims a one-time pairing code (`amc pair create` inside the workspace).
// With --pairing-code-file the probe claims it first; an absent file means no code.
//
// Plain Node (>=20), no npm dependencies, so it runs inside the runtime image.
// Credentials are read from files and never printed. Exit 0 only on "verified" or "verified-prefix".
// Contract: docs/NATIVE_STUDIO_TASKS.md "API clients and hosted workspaces".
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const API = "/api/v1/native-tasks";
const INTENT = "task-workspace-v1";
// An unanchored "workspace-key-consistency" verdict never counts: an unpinned key does not verify (P0-51).
const VERIFIED = new Set(["externally-anchored"]);
const PREFIX = "anchored-prefix";
const SETTLED = new Set(["idle", "failed", "closed", "released"]);
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

class ProbeFailure extends Error {}

// A concurrent audit append can change the authenticated head while a verifier reads it.
// Only the standalone refusal is retryable. A failed trust check may carry the same sentence as a suffix.
export function probeCanRefresh(view) {
  return view.state === "closed" && view.verification === "failed" &&
    view.error === "Recorded history changed during verification. Refresh and explicitly verify the current snapshot; the earlier verdict is not current.";
}

function validScope(view) {
  const { scope, unfinalizedSessions: open } = view.verificationScope ?? {};
  if (!Array.isArray(open)) return false;
  if (VERIFIED.has(view.verification)) return scope === "complete-ledger" && open.length === 0;
  return view.verification === PREFIX && scope === "verified-prefix" && open.length > 0 &&
    open.every(id => typeof id === "string" && id.trim() && id !== view.sessionId);
}

/** Run the probe; never throws. Returns {status: "verified"|"verified-prefix"|"failed", steps, ...}. */
export async function governedTurnProbe(options) {
  const { baseUrl, username, password, pairingCode, agentId = "default", fetchImpl = fetch,
    timeoutMs = 120_000, readyTimeoutMs = 0, pollMs = 500 } = options;
  const origin = new URL(baseUrl).origin;
  const steps = [];
  const result = { kind: "amc.governed-turn-probe/1", status: "failed", failedStep: null, baseUrl: origin, agentId, taskId: null, sessionId: null, verificationAttempts: 0, verification: null, verificationScope: null, steps };
  const deadline = Date.now() + timeoutMs;
  let cookie = "";
  let csrf = "";

  function remaining() {
    const ms = deadline - Date.now();
    if (!(ms > 0)) throw new ProbeFailure("probe timeout");
    return Math.min(30_000, Math.ceil(ms));
  }
  const waitForUpdate = () => delay(Math.min(pollMs, remaining()));
  async function call(path, { method = "GET", body } = {}) {
    const headers = { accept: "application/json", connection: "close" };
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers["content-type"] = "application/json";
    if (method !== "GET" && path.startsWith(API)) Object.assign(headers, { origin, "x-amc-native-intent": INTENT, "x-amc-native-csrf": csrf });
    const response = await fetchImpl(origin + path, { method, headers, redirect: "error", body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(remaining()) });
    const text = await response.text();
    remaining();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON bodies are reported by status only */ }
    return { status: response.status, json, headers: response.headers };
  }
  async function step(id, run) {
    try {
      const detail = await run();
      steps.push({ id, status: "passed", ...detail });
    } catch (error) {
      steps.push({ id, status: "failed", detail: error instanceof ProbeFailure ? error.message : `request error: ${error.message}` });
      throw new ProbeFailure(id);
    }
  }
  const expect = (condition, message) => { if (!condition) throw new ProbeFailure(message); };

  try {
    // One ready window for liveness and readiness: a container that is still starting refuses connections.
    const until = Date.now() + readyTimeoutMs;
    await step("healthz", async () => {
      for (;;) {
        let status;
        try { ({ status } = await call("/healthz")); } catch (error) { if (Date.now() >= until) throw error; }
        if (status === 200) return { httpStatus: status };
        expect(status === undefined || Date.now() < until, `GET /healthz answered ${status}`);
        await waitForUpdate();
      }
    });
    await step("readyz", async () => {
      for (;;) {
        const { status, json } = await call("/readyz");
        if (status === 200) return { httpStatus: status };
        if (Date.now() >= until) throw new ProbeFailure(`GET /readyz answered ${status}${json?.reasons ? `: ${JSON.stringify(json.reasons)}` : ""}`);
        await waitForUpdate();
      }
    });
    // pairingCode: a string, or a function that mints one once Studio is ready (the rollback drill).
    if (pairingCode) await step("pair", async () => {
      const code = typeof pairingCode === "function" ? await pairingCode() : pairingCode;
      const { status, headers } = await call("/pair/claim", { method: "POST", body: { code } });
      expect(status === 200, `POST /pair/claim answered ${status}`);
      const paired = (headers.getSetCookie?.() ?? []).find((value) => value.startsWith("amc_pairing="));
      expect(paired, "pair claim set no amc_pairing cookie");
      cookie = paired.split(";")[0];
      return { httpStatus: status };
    });
    await step("login", async () => {
      const { status, headers } = await call("/auth/login", { method: "POST", body: { username, password } });
      expect(status !== 202, "Use a separate OPERATOR account for the deployment check. Keep the owner authenticator private.");
      expect(status === 200, `POST /auth/login answered ${status}`);
      const session = (headers.getSetCookie?.() ?? []).find((value) => /^amc_session(_[0-9a-f]{10})?=./.test(value));
      expect(session, "login set no amc_session cookie");
      cookie = session.split(";")[0];
      return { httpStatus: status };
    });
    await step("csrf", async () => {
      const { status, json } = await call("/auth/me");
      expect(status === 200 && /^[a-f0-9]{64}$/.test(json?.nativeCsrfToken ?? ""), `GET /auth/me answered ${status} without a native CSRF token`);
      expect(Array.isArray(json.roles) && json.roles.length === 1 && json.roles[0] === "OPERATOR",
        "The deployment check requires an account with only the OPERATOR role.");
      csrf = json.nativeCsrfToken;
      return { httpStatus: status };
    });
    await step("options", async () => {
      const { status, json } = await call(`${API}/options?agentId=${encodeURIComponent(agentId)}`);
      expect(status === 200 && json?.ok, `GET ${API}/options answered ${status}`);
      const data = json.data;
      expect(data.executionBlocked !== true, "workspace is read-only: native execution is blocked");
      expect((data.providers ?? []).some((provider) => provider.id === "stub"), "the stub provider is not admitted");
      expect(data.agentId === agentId, "the requested agent is not admitted");
      return { httpStatus: status, agentId };
    });
    const query = `?agentId=${encodeURIComponent(agentId)}`;
    const revision = 1;
    const body = { clientRequestId: randomUUID(), agentId, provider: "stub", tools: "none",
      prompt: "AMC post-deploy governed-turn probe.", maxSteps: 1, maxTokens: 64 };
    // A consistent task can still belong to an earlier run. Match the original request before trusting a task ID.
    function matchesRequest(view) {
      return view?.clientRequestId === body.clientRequestId && view.lastClientRequestId === body.clientRequestId &&
        view.agentId === agentId && view.provider === body.provider && view.tools === body.tools &&
        view.maxSteps === body.maxSteps && view.maxTokens === body.maxTokens && view.revision === revision;
    }
    await step("submit", async () => {
      const { status, json } = await call(API, { method: "POST", body });
      const submitted = json?.data;
      expect(status === 202 && json?.ok === true && typeof submitted?.taskId === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,199}$/.test(submitted.taskId)
        && matchesRequest(submitted) && typeof submitted.sessionId === "string" && submitted.sessionId.trim(),
        `POST ${API} answered ${status}${json?.error ? `: ${json.error}` : ""}`);
      result.taskId = submitted.taskId;
      result.sessionId = submitted.sessionId;
      return { httpStatus: status, taskId: result.taskId };
    });
    const path = `${API}/${result.taskId}`;
    function sameTurn(view) {
      expect(matchesRequest(view) && view.taskId === result.taskId && view.sessionId === result.sessionId, "submitted request, task or session changed");
      return view;
    }
    async function poll() {
      const { status, json } = await call(`${path}${query}&cursor=0`);
      expect(status === 200 && json?.ok === true, `GET ${API}/:taskId answered ${status}`);
      return sameTurn(json.data?.task);
    }
    await step("turn", async () => {
      let task = await poll();
      while (!SETTLED.has(task.state)) {
        await waitForUpdate();
        task = await poll();
      }
      expect(task.state === "idle", `turn ended in state ${task.state}${task.error ? `: ${task.error}` : ""}`);
      return { state: task.state, revision };
    });
    await step("verify", async () => {
      let view;
      for (let attempt = 1; ; attempt++) {
        result.verificationAttempts = attempt;
        const { status, json } = await call(`${path}/verify${query}`, { method: "POST", body: { expectedRevision: revision } });
        expect(status === 200 && json?.ok === true, `POST ${API}/:taskId/verify answered ${status}${json?.error ? `: ${json.error}` : ""}`);
        view = sameTurn(json.data);
        while (view.state === "verifying") {
          await waitForUpdate();
          view = await poll();
        }
        if (attempt >= 3 || !probeCanRefresh(view)) break;
        await waitForUpdate();
        expect(probeCanRefresh(await poll()), "task changed before recheck");
      }
      result.verification = view.verification;
      result.verificationScope = view.verificationScope ?? null;
      expect(view.state === "closed" && validScope(view), `verification is ${view.verification}${view.error ? `: ${view.error}` : ""}`);
      return { httpStatus: 200, state: view.state, verification: view.verification, verificationScope: result.verificationScope };
    });

    result.status = result.verification === PREFIX ? "verified-prefix" : "verified";
  } catch (error) {
    result.status = "failed";
    result.failedStep = error instanceof ProbeFailure ? error.message : "probe";
  }
  return result;
}

function parseArgs(argv) {
  const known = ["base-url", "username-file", "password-file", "pairing-code-file", "agent-id", "ready-timeout-ms", "timeout-ms", "out"];
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "");
    if (!known.includes(key) || argv[i + 1] === undefined) throw new Error(`unknown or incomplete option ${argv[i]}`);
    args[key] = argv[i + 1];
  }
  for (const key of ["base-url", "username-file", "password-file"]) if (!args[key]) throw new Error(`--${key} is required`);
  return args;
}

// realpath: Kubernetes mounts ConfigMap files as symlinks, and import.meta.url names the resolved file.
const invokedDirectly = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`governed-turn-probe: ${error.message}`);
    process.exit(2);
  }
  const secret = (path) => readFileSync(path, "utf8").replace(/\r?\n$/, "");
  const result = await governedTurnProbe({
    baseUrl: args["base-url"], username: secret(args["username-file"]), password: secret(args["password-file"]),
    pairingCode: args["pairing-code-file"] && existsSync(args["pairing-code-file"]) ? secret(args["pairing-code-file"]) : undefined,
    agentId: args["agent-id"] ?? "default", readyTimeoutMs: Number(args["ready-timeout-ms"] ?? 0), timeoutMs: Number(args["timeout-ms"] ?? 120_000)
  });
  const text = JSON.stringify(result, null, 2);
  if (args.out) writeFileSync(args.out, `${text}\n`);
  console.log(text);
  // Exit 0 for both; the printed status says which (a helm test log shows "verified-prefix" explicitly).
  process.exit(result.status === "verified" || result.status === "verified-prefix" ? 0 : 1);
}
