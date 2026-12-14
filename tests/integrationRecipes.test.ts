import { once } from "node:events";
import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, cpSync, constants, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import examples from "./fixtures/frameworkExamples.json" with { type: "json" };
import { vendorReply } from "./fixtures/frameworkUpstream.js";
import { adaptersConfigureCli, adaptersRunCli } from "../src/adapters/adapterCli.js";
import { frameworkProgram } from "../src/adapters/frameworkProgram.js";
import { listBuiltInAdapters } from "../src/adapters/registry.js";
import { pickFreePort } from "../src/e2e/smokeSteps.js";
import { initGatewayConfig } from "../src/gateway/config.js";
import { openLedger } from "../src/ledger/ledger.js";
import { runStudioForeground } from "../src/studio/studioSupervisor.js";
import { integrateScaffoldCli } from "../src/setup/integrateScaffoldCli.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { initWorkspace } from "../src/workspace.js";

// Stand-ins exercise the actual launcher, lease, gateway, process observations and ledger.
// They do not import a framework or run a vendor program. An ordinary user supplies their own script.
const runtimes: Record<string, string> = {
  "generic-cli": "node", "langchain-node": "node", "openai-agents-sdk": "node", "semantic-kernel": "node",
  "langchain-python": "python3", "langgraph-python": "python3", "crewai-cli": "python3",
  "autogen-cli": "python3", "llamaindex-python": "python3", "python-amc-sdk": "python3"
};
const names = [...Object.keys(runtimes), "openhands-cli"];
const routes = listBuiltInAdapters().filter(item => names.includes(item.id)).map(item => item.id);
const workspace = mkdtempSync(join(tmpdir(), "amc-recipe-"));
const script = (runtime: string) => join(workspace, runtime === "node" ? "agent with spaces.mjs" : "agent with spaces.py");
const hits: string[] = [];
const upstream = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (vendorReply(req, res, body, hits)) return;
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404).end();
    return;
  }
  const packet = JSON.parse(body);
  if (!Array.isArray(packet.messages) || !packet.messages.length || packet.stream) {
    res.writeHead(400).end();
    return;
  }
  hits.push(packet.messages[0].content);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ id: "chatcmpl-test", object: "chat.completion", created: 1767225600, model: packet.model,
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: process.env.AMC_FRAMEWORK_VENDOR === "crew" ? "Final Answer: Box B" : "test only" } }],
    usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }));
});
let studio: Awaited<ReturnType<typeof runStudioForeground>> | undefined;

beforeAll(async () => {
  expect(routes.sort()).toEqual(names.sort());
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  writeFileSync(script("node"), `const env = process.env;
const base = new URL(env.OPENAI_BASE_URL);
if (base.hostname !== "127.0.0.1") throw Error("loopback only");
const body = {model:"demo-model", messages:[{role:"user",content:process.argv[2]}]};
const response = await fetch(base.href + "/v1/chat/completions", {method:"POST", redirect:"error", signal:AbortSignal.timeout(10000),
  headers:{"content-type":"application/json","x-amc-agent-id":env.AMC_AGENT_ID,authorization:"Bearer "+env.OPENAI_API_KEY},
  body:JSON.stringify(body)});
if(!response.ok) throw Error("gateway rejected local example " + response.status);
console.log("demo request received");`);
  writeFileSync(script("python3"), `import http.client, json, os, sys, urllib.parse
base = urllib.parse.urlsplit(os.environ["OPENAI_BASE_URL"])
if base.hostname != "127.0.0.1": raise ValueError("loopback only")
client = http.client.HTTPConnection(base.hostname, base.port, timeout=10)
payload = {"model":"demo-model", "messages":[{"role":"user","content":sys.argv[1]}]}
headers = {"Content-Type":"application/json", "x-amc-agent-id":os.environ["AMC_AGENT_ID"], "Authorization":"Bearer "+os.environ["OPENAI_API_KEY"]}
client.request("POST",base.path+"/v1/chat/completions",json.dumps(payload),headers)
response = client.getresponse()
if response.status != 200: raise ValueError("gateway rejected local example " + str(response.status))
response.read()
print("demo request received")
`);
  // Keep real vendor executables off this test path even when installed on the developer's machine.
  const python = process.env.AMC_TEST_SDK_PYTHON;
  vi.stubEnv("PATH", [workspace, ...(python ? [dirname(python)] : []), process.env.PATH].join(delimiter));
  vi.stubEnv("PYTHONPATH", workspace);
  vi.stubEnv("PYTHONDONTWRITEBYTECODE", "1");
  vi.stubEnv("AMC_BRIDGE_URL", "http://127.0.0.1:1");
  vi.stubEnv("AMC_TOKEN", "parent-bridge-fixture");
  vi.stubEnv("RECIPE_OWNER_CREDENTIAL", "local-gateway-credential");
  if (process.env.AMC_TEST_SDK_NODE_PACKAGES) {
    // Copy the disposable npm installation. The workspace must never point cleanup at the user's packages.
    cpSync(resolve(process.env.AMC_TEST_SDK_NODE_PACKAGES), join(workspace, "node_modules"), {
      recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE
    });
    mkdirSync(join(workspace, "frameworks"));
    writeFileSync(join(workspace, "package.json"), '{"type":"module","private":true}');
  }
  // Check SDK traffic in a separate environment. Never contact a vendor during this qualification.
  writeFileSync(join(workspace, "sitecustomize.py"), `import os,sys
def local_only(event, args):
    if event in ("socket.connect", "socket.getaddrinfo"):
        host = args[1][0] if event == "socket.connect" else args[0]
        if host not in ("127.0.0.1", "::1", "localhost"):
            raise PermissionError("local fixtures only")
sys.addaudithook(local_only)
os.environ["AMC_TEST_LOCAL_ONLY"] = "1"
`);
  writeFileSync(join(workspace, "autogen.py"), "raise SystemExit(3)\n");
  for (const cli of ["claude", "gemini", "openclaw", "hermes"]) {
    writeFileSync(join(workspace, cli), `#!/usr/bin/env node
if(process.argv[2]==="--version")console.log("1.0.0");
else if(process.argv.length === 3 && process.argv[2] === "--help")console.log("Help fixture");
else process.exitCode=4;
`, { mode: 0o700 });
  }
  for (const cli of ["openhands", "crewai"]) {
    writeFileSync(join(workspace, cli), `#!/usr/bin/env node
if(process.argv[2]==="--version")console.log("0.0.0");
else if(process.argv[2]==="openhands-cli")import(${JSON.stringify(script("node"))});
else process.exitCode=3;
`, { mode: 0o700 });
  }
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  if (!address || typeof address === "string") throw Error("No local upstream");
  initGatewayConfig(workspace, {
    listen: { host: "127.0.0.1", port: await pickFreePort() },
    redaction: { headerKeysDenylist: ["authorization", "x-api-key"], jsonPathsDenylist: ["$.api_key"], textRegexDenylist: ["fixture-private-flag"] },
    upstreams: { local: { baseUrl: "http://127.0.0.1:" + address.port, auth: { type: "none" }, allowLocalhost: true },
      unrelated: { baseUrl: "https://example.invalid", auth: { type: "bearer_env", env: "RECIPE_OWNER_CREDENTIAL" } }
    },
    routes: ["/openai", "/local", "/anthropic", "/gemini"].map(prefix => ({
      prefix, upstream: "local", stripPrefix: true, openaiCompatible: prefix === "/openai" || prefix === "/local"
    })),
    streamPassthrough: false, proxy: { enabled: false, port: await pickFreePort(), allowlistHosts: [], denyByDefault: true },
    lease: { allowQueryCarrier: false }
  });
  const apiPort = await pickFreePort();
  writeFileSync(join(workspace, "adapter-environment.cjs"), `
const { AMC_BRIDGE_URL, AMC_LEASE, AMC_TOKEN, RECIPE_OWNER_CREDENTIAL } = process.env;
if (AMC_BRIDGE_URL !== "http://127.0.0.1:${apiPort}") throw Error("wrong Studio origin");
if (!AMC_LEASE || AMC_TOKEN !== AMC_LEASE || RECIPE_OWNER_CREDENTIAL) throw Error("incorrect credential boundary");
`);
  studio = await runStudioForeground({ workspace, apiPort, dashboardPort: await pickFreePort() });
}, 120_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await studio?.stop();
  if (upstream.listening) await new Promise<void>(done => upstream.close(() => done()));
  rmSync(workspace, { recursive: true, force: true });
}, 60_000);

function ledgerRows() {
  const ledger = openLedger(workspace);
  try { return ledger.getAllEvents(); } finally { ledger.close(); }
}

async function execute(adapterId: string, command: string[]) {
  const previous = ledgerRows().length;
  let sessionId: string;
  if (process.env.AMC_TEST_SDK_CLI === "1") {
    const cli = resolve("dist/cli.js");
    const { stdout } = await promisify(execFile)(process.execPath,
      [cli, "adapters", "run", "--agent", "default", "--adapter", adapterId, "--", ...command],
      { cwd: workspace, timeout: 90_000, env: { ...process.env, NO_COLOR: "1" } });
    expect(stdout).not.toContain("forced SIMULATE");
    expect(stdout).toContain("exit code: 0");
    sessionId = stdout.match(/^session: (.+)$/mu)?.[1]?.trim() ?? "";
    expect(sessionId).not.toBe("");
  } else {
    const result = await adaptersRunCli({ workspace, agentId: "default", adapterId, command, cliProgram: true });
    expect(result.exitCode).toBe(0);
    expect(result.forcedSimulate).toBe(false);
    sessionId = result.sessionId;
  }
  const rows = ledgerRows().slice(previous);
  for (const type of ["agent_process_started", "agent_process_exited"]) {
    const processRows = rows.filter(row => row.session_id === sessionId && row.event_type === type);
    expect(processRows).toHaveLength(1);
    expect(JSON.parse(processRows[0]!.meta_json)).toMatchObject({ adapterId, agentId: "default" });
  }
  return rows.filter(row => row.event_type === "llm_request");
}

test.each(routes)("the %s recipe runs the supplied program and observes one local gateway request", async adapterId => {
  const runtime = runtimes[adapterId];
  const before = hits.length;
  const requests = await execute(adapterId, runtime ? [runtime, script(runtime), adapterId] : [adapterId]);
  expect(hits.slice(before)).toEqual([adapterId]);
  expect(requests).toHaveLength(1);
  expect(JSON.parse(requests[0]!.meta_json)).toMatchObject({ lease_carrier: "authorization" });
}, 60_000);

test.each(["claude-cli", "gemini-cli", "openclaw-cli", "hermes-cli"])(
  "the %s executable receives help arguments once and leaves only process records", async adapterId => {
    const before = hits.length;
    expect(await execute(adapterId, ["--help"])).toHaveLength(0);
    expect(hits.length).toBe(before);
  }, 90_000
);

test("a child that makes no request leaves only process evidence", async () => {
  const before = hits.length;
  expect(await execute("generic-cli", ["node", "-e", "console.log('offline')"])).toHaveLength(0);
  expect(hits).toHaveLength(before);
}, 60_000);

test("only explicit matching built-in framework runtimes replace the sample", () => {
  const command = ["python3", "agent.py"];
  expect(frameworkProgram({ adapterId: "langgraph-python", command })).toBeUndefined();
  expect(frameworkProgram({ cliProgram: true, command })).toBeUndefined();
  for (const adapterId of ["deepseek-harness", "custom-agent", "claude-cli", "generic-cli", "openhands-cli"]) {
    expect(frameworkProgram({ adapterId, cliProgram: true, command })).toBeUndefined();
  }
  expect(() => frameworkProgram({ adapterId: "langchain-node", cliProgram: true, command })).toThrow(/node/);
  expect(() => frameworkProgram({ adapterId: "langgraph-python", cliProgram: true, command: ["python3"] })).toThrow(/program/);
});

test("the child receives this Studio's bridge and a fresh lease without upstream credentials", async () => {
  expect(await execute("generic-cli", ["node", join(workspace, "adapter-environment.cjs")])).toHaveLength(0);
}, 120_000);

async function reportDemo(framework: string, program: string) {
  await configureExample("generic-cli", "/openai", "gpt-4o-mini", true);
  const app = mkdtempSync(join(workspace, "template-" + framework + "-"));
  expect(integrateScaffoldCli(framework, app, () => {})).toBe(0);
  const isNode = framework === "express";
  const file = join(app, isNode ? "main.mjs" : "main.py");
  writeFileSync(file, program);
  const previous = ledgerRows().length;
  expect(await execute("generic-cli", [isNode ? "node" : "python3", file])).toHaveLength(0);
  const reports = ledgerRows().slice(previous).filter(row => JSON.parse(row.meta_json).source === "bridge-report");
  expect(reports).toHaveLength(1);
  const report = reports[0]!;
  const ledger = openLedger(workspace);
  try {
    expect(ledger.getSessionById(report.session_id)?.session_seal_sig).toBeTruthy();
    expect(JSON.parse(report.meta_json)).toMatchObject({ trustTier: "SELF_REPORTED", agentId: "default" });
    const result = readEventPayload(workspace, report);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      const data = JSON.parse(result.bytes.toString("utf8"));
      expect(data).toEqual({ framework, event: isNode ? "response_finished" : ["fastapi", "flask"].includes(framework) ? "response_prepared" : "model_callback" });
    }
  } finally { ledger.close(); }
}

test("the generated reporter confirms a valid receipt and warns on missing, invalid or off-machine settings", () =>
  reportDemo("express", `
import { reportResponse } from "./src/middleware/amcReport.ts";
const { AMC_BRIDGE_URL, AMC_LEASE } = process.env;
const messages = [];
console.warn = (...args) => messages.push(args.join(" "));
delete process.env.AMC_LEASE;
await reportResponse();
process.env.AMC_LEASE = "invalid-credential-fixture";
await reportResponse();
process.env.AMC_LEASE = AMC_LEASE;
process.env.AMC_BRIDGE_URL = "https://example.invalid";
await reportResponse();
process.env.AMC_BRIDGE_URL = AMC_BRIDGE_URL;
await reportResponse();
if (messages.length !== 3 || !messages[0].includes("skipped") || !messages[1].includes("could not confirm")
  || !messages[2].includes("skipped") || messages.some(x => x.includes(AMC_LEASE) || x.includes("invalid-credential-fixture"))) {
  throw Error("Unexpected reporting result");
}
`), 120_000);

if (process.env.AMC_TEST_SDK_PYTHON) {
  const apps = {
    fastapi: `from fastapi import FastAPI
from fastapi.testclient import TestClient
from middleware.amc_middleware import AMCEvidenceMiddleware
app = FastAPI()
app.add_middleware(AMCEvidenceMiddleware)
from fastapi.responses import StreamingResponse
@app.get("/private-route")
def index():
    def broken():
        yield b"private result"
        raise RuntimeError("stream stopped")
    return StreamingResponse(broken())
try:
    TestClient(app).get("/private-route", headers={"Authorization":"Bearer incoming-fixture"})
except Exception as exc:
    assert "stream stopped" in repr(exc)
else:
    raise AssertionError("expected the stream to stop")`,
    flask: `from flask import Flask
from middleware.amc_flask import init_amc
app = Flask(__name__)
init_amc(app)
@app.get("/private-route")
def index():
    def broken():
        yield b"private result"
        raise RuntimeError("stream stopped")
    return app.response_class(broken())
result = app.test_client().get("/private-route", headers={"Authorization":"Bearer incoming-fixture"})
try:
    result.get_data()
except RuntimeError as exc:
    assert "stream stopped" in str(exc)
else:
    raise AssertionError("expected the stream to stop")`,
    langchain: `from callbacks.amc_callback import AMCCallbackHandler
from langchain_core.language_models.fake import FakeListLLM
llm = FakeListLLM(responses=["private result"], callbacks=[AMCCallbackHandler()])
assert llm.invoke("private question") == "private result"`,
    llamaindex: `from callbacks.amc_llamaindex import AMCLlamaIndexHandler
from llama_index.core.callbacks import CallbackManager
from llama_index.core.llms import MockLLM
llm = MockLLM(callback_manager=CallbackManager([AMCLlamaIndexHandler()]))
assert llm.complete("private question").text`
  };
  test.each(Object.entries(apps))("the generated %s integration leaves one sealed self-report", reportDemo, 120_000);
}

if (process.env.AMC_TEST_SDK_NODE_PACKAGES) {
  test("the generated express integration leaves one sealed self-report", () => reportDemo("express", `
import express from "express";
import { once } from "node:events";
import { amcEvidenceMiddleware } from "./src/middleware/amcMiddleware.ts";
const app = express();
app.use(amcEvidenceMiddleware());
app.get("/private-route", (_, res) => res.send("private result"));
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const response = await fetch("http://127.0.0.1:" + server.address().port + "/private-route", {
    headers: { authorization: "Bearer incoming-fixture", "x-amc-lease":"private client header" }
  });
  if ((await response.text()) !== "private result") throw Error("Incorrect response");
} finally { server.close(); }
`), 120_000);
}

async function configureExample(adapterId: string, route = "/openai", model = "gpt-4o-mini", allowReports = false) {
  if (process.env.AMC_TEST_SDK_CLI === "1") {
    await promisify(execFile)(process.execPath,
      [resolve("dist/cli.js"), "adapters", "configure", "--agent", "default", "--adapter", adapterId,
        "--route", route, "--model", model, "--model-only", ...(allowReports ? ["--allow-reports"] : [])],
      { cwd: workspace, timeout: 90_000, env: { ...process.env, NO_COLOR: "1" } });
  } else {
    adaptersConfigureCli({ workspace, agentId: "default", adapterId, route, model, mode: "SUPERVISE", modelOnly: true, allowReports });
  }
}

async function checkProgram({ id, file, route, model, carrier, runtime, requests: count }: typeof examples[number]) {
  let program = resolve("examples", file);
  if (runtime === "node") {
    const folder = join(workspace, id);
    mkdirSync(folder, { recursive: true });
    program = join(folder, basename(file));
    copyFileSync(resolve("examples", file), program);
    copyFileSync(resolve("examples/frameworks/gateway.mjs"), join(workspace, "frameworks/gateway.mjs"));
  }
  await configureExample(id, route, model);
  const before = hits.length;
  const start = ledgerRows().length;
  const requests = await execute(id, [runtime, program]);
  expect(requests).toHaveLength(count);
  expect(hits.length - before).toBe(count);
  const rows = ledgerRows().slice(start);
  const responses = rows.filter(row => row.event_type === "llm_response").map(row => JSON.parse(row.meta_json));
  expect(responses).toHaveLength(count);
  expect(rows.filter(row => row.event_type === "tool_action")).toHaveLength(0);
  const path = route === "/gemini" ? `/gemini/v1beta/models/${model}:generateContent`
    : route === "/anthropic" ? "/anthropic/v1/messages" : route + "/v1/chat/completions";
  const seen = new Set<string>();
  for (const request of requests) {
    const meta = JSON.parse(request.meta_json);
    expect(meta).toMatchObject({ agentId: "default", lease_carrier: carrier, model });
    expect(meta.request_id).toBeTruthy();
    expect(meta.leaseId).toBeTruthy();
    const payload = readEventPayload(workspace, request);
    if (payload.status !== "ok") throw Error("Cannot read the recorded request.");
    expect(JSON.parse(payload.bytes.toString("utf8"))).toMatchObject({ path, method: "POST", request_id: meta.request_id });
    expect(responses.filter(r => r.request_id === meta.request_id)).toMatchObject([
      { agentId: "default", leaseId: meta.leaseId, statusCode: 200, model }
    ]);
    seen.add(meta.request_id);
  }
  expect(seen.size).toBe(count);
}

const vendor = process.env.AMC_FRAMEWORK_VENDOR;
const installed = examples.filter(({ setup, runtime }) => vendor ? setup === vendor :
  setup === "base" && (runtime === "node" ? process.env.AMC_TEST_SDK_NODE_PACKAGES : process.env.AMC_TEST_SDK_PYTHON));
for (const example of installed) {
  test(`installed SDK ${example.file} on ${example.route}`, () => checkProgram(example), 180_000);
}

test("report permission is separate from inference and neither grants tools", async () => {
  const entry = join(workspace, "explicit-report.mjs");
  writeFileSync(entry, `
import { randomUUID } from "node:crypto";
const { AMC_BRIDGE_URL, AMC_LEASE } = process.env;
const permitted = process.argv[2] === "yes";
const { scopes } = JSON.parse(Buffer.from(AMC_LEASE.split(".")[0], "base64url").toString());
if (scopes.sort().join() !== (permitted ? "bridge:report,gateway:inference" : "gateway:inference")) throw Error("invalid grants");
const response = await fetch(AMC_BRIDGE_URL + "/bridge/telemetry", {
  method: "POST", headers: {"content-type":"application/json", "x-amc-lease":AMC_LEASE},
  body:JSON.stringify({sessionId:"report-"+randomUUID(),eventType:"agent_stdout",complete:true,payload:{event:"response_finished"}})
});
if (permitted ? !response.ok : response.status !== 403) throw Error("unexpected report response " + response.status);
await response.text();
`);
  for (const allowed of [false, true]) {
    await configureExample("generic-cli", "/openai", "gpt-4o-mini", allowed);
    const previous = ledgerRows().length;
    expect(await execute("generic-cli", ["node", entry, allowed ? "yes" : "no"])).toHaveLength(0);
    const rows = ledgerRows().slice(previous);
    const reports = rows.filter(row => JSON.parse(row.meta_json).source === "bridge-report");
    expect(reports).toHaveLength(allowed ? 1 : 0);
    expect(rows.filter(row => row.event_type === "tool_action")).toHaveLength(0);
    if (allowed) expect(JSON.parse(reports[0]!.meta_json).trustTier).toBe("SELF_REPORTED");
  }
}, 180_000);

test("a model-only example can reach its model and cannot spend a tool grant or change route", async () => {
  await configureExample("generic-cli");
  const before = hits.length;
  const entry = join(workspace, "check-example.mjs");
  writeFileSync(entry, `
const { AMC_LEASE, AMC_AGENT_ID, AMC_GATEWAY_URL, AMC_MODEL } = process.env;
const lease = JSON.parse(Buffer.from(AMC_LEASE.split(".")[0], "base64url").toString());
function only(values, allowed) {return values.length === 1 && values[0] === allowed;}
if (!only(lease.scopes, "gateway:inference") || !only(lease.modelAllowlist, AMC_MODEL) ||
    !only(lease.routeAllowlist, "/openai/v1/chat/completions")) throw Error("excess permission");
for (const [path, model, method, ok] of [["/v1/chat/completions", "another-model", "POST", false],
                                   ["/v1/responses", AMC_MODEL, "POST", false],
                                   ["/v1/chat/completions/other", AMC_MODEL, "POST", false],
                                   ["/v1/chat/completions", AMC_MODEL.toUpperCase(), "POST", false],
                                   ["/v1/chat/completions", AMC_MODEL, "PUT", false],
                                   ["/v1/chat/completions", AMC_MODEL, "POST", true]]) {
  const r = await fetch(AMC_GATEWAY_URL + path, {
    method, headers: {"content-type":"application/json","x-amc-agent-id":AMC_AGENT_ID,authorization:"Bearer "+AMC_LEASE},
    body:JSON.stringify({model,messages:[{role:"user",content:"one permitted model"}]}) });
  if (ok ? r.status !== 200 : ![401,403].includes(r.status)) throw Error("unexpected permission " + r.status);
  await r.text();
}`);
  expect(await execute("generic-cli", ["node", entry])).toHaveLength(1);
  expect(hits.slice(before)).toEqual(["one permitted model"]);
}, 120_000);

test("a model-only profile refuses wildcards and unknown endpoint families", async () => {
  await expect(configureExample("generic-cli", "/openai", "gpt*")).rejects.toThrow(/model/i);
  await expect(configureExample("generic-cli", "/custom", "gpt-4o-mini")).rejects.toThrow(/route/i);
}, 120_000);

test("adapter output protects a split line in both streams through the final unterminated line", async () => {
  const entry = join(workspace, "example-output.mjs");
  writeFileSync(entry, `
for (const stream of [process.stdout,process.stderr]) {
  stream.write("desk\\nfixture-");
  await new Promise(resolve => setTimeout(resolve, 90));
  stream.write("private-flag\\nend of check");
}`);
  const start = ledgerRows().length;
  await execute("generic-cli", ["node", entry]);
  const rows = ledgerRows().slice(start);
  for (const stream of ["agent_stdout", "agent_stderr"]) {
    const text = rows.filter(row => row.event_type === stream).map(row => {
      const stored = readEventPayload(workspace, row);
      if (stored.status !== "ok") throw Error("Missing output");
      return stored.bytes.toString("utf8");
    }).join("");
    expect(text).toBe("desk\n<AMC_REDACTED>\nend of check");
  }
}, 60_000);

test("an unavailable program leaves a sealed failure and no observed process start", async () => {
  const before = ledgerRows().length;
  const command = join(workspace, "missing-runtime-fixture");
  await expect(adaptersRunCli({ workspace, agentId: "default", adapterId: "generic-cli",
    command: [command, "private-argument-fixture"], cliProgram: true })).rejects.toThrow();
  const rows = ledgerRows().slice(before);
  expect(rows.filter(row => row.event_type === "agent_process_started")).toHaveLength(0);
  const failed = rows.filter(row => JSON.parse(row.meta_json).refused === "adapter_launch_failed");
  expect(failed).toHaveLength(1);
  const failure = failed[0]!;
  expect(JSON.parse(failure.meta_json)).toMatchObject({ spawnObserved: false, exitCode: null, agentId: "default" });
  const ledger = openLedger(workspace);
  try { expect(ledger.getSessionById(failure.session_id)?.session_seal_sig).toBeTruthy(); }
  finally { ledger.close(); }
  const stored = readEventPayload(workspace, failure);
  expect(stored.status).toBe("ok");
  if (stored.status === "ok") expect(stored.bytes.toString("utf8")).not.toContain("private-argument-fixture");
}, 60_000);
