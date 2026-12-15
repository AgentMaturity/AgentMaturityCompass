// Run after a local build. Only synthetic requests, directed at a disposable Studio on loopback.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import { mkdirSync, mkdtempSync, unlinkSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const fixture = fileURLToPath(new URL("../qualification/otel-agent-sdks/record.py", import.meta.url));
if (process.argv.length !== 3) throw Error("Pass the path to python in the pinned qualification environment.");
const python = resolve(process.argv[2]);
const path = process.env.PATH;
const home = homedir();
const isolation = [];
if (process.platform === "darwin") {
  const privateFiles = [".amc", ".aws", ".claude", ".config", ".codex/auth.json", ".ssh", "Library/Keychains"];
  const block = privateFiles.map(name => "(subpath " + JSON.stringify(join(home,name)) + ")").join(" ");
  isolation.push("/usr/bin/sandbox-exec", "-p", [
    "(version 1)", "(allow default)", "(deny network-outbound)", '(allow network-outbound (remote ip "localhost:*"))',
    "(deny file-read* " + block + ")", '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc"))',
  ].join("\n"));
} else if (process.platform !== "linux" || Object.values(networkInterfaces()).flat().some(address => !address?.internal)) {
  throw Error("Use macOS or an isolated Linux network namespace with only loopback.");
}

process.umask(0o077);
const root = mkdtempSync(join(tmpdir(), "amc-otel-projects-"));
const workspace = join(root, "workspace");
mkdirSync(workspace, { mode: 0o700 });
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, {
  PATH: path, HOME: root, TMPDIR: root, AMC_HOME: join(root, "home"), AMC_CONTROL_CHECKPOINT_DIR: join(root, "checkpoints"),
  AMC_VAULT_PASSPHRASE: randomBytes(32).toString("hex"),
});

const { initWorkspace } = await import("../dist/workspace.js");
const { getPublicKeyPem } = await import("../dist/crypto/keys.js");
const { boundProviderKey } = await import("../dist/keys/keyset.js");
const { ensureLeaseRevocationStore } = await import("../dist/leases/leaseCli.js");
const { startStudioApiServer } = await import("../dist/studio/studioServer.js");
const cli = fileURLToPath(new URL("../dist/amc.js", import.meta.url));
const { firstTraceReceipt } = await import("../dist/watch/otlpFirstReceipt.js");
const { listProjectedSpans } = await import("../dist/watch/traceProjection.js");
const agent = "sdk-qualification";
initWorkspace({ workspacePath: workspace, agentId: agent, trustBoundaryMode: "isolated" });
ensureLeaseRevocationStore(workspace);
const monitor = boundProviderKey(workspace, "ledger-row")?.publicKeyPem ?? getPublicKeyPem(workspace, "monitor");
const fingerprint = createHash("sha256").update(monitor).digest("hex");
const requests = [];
subscribe("http.server.response.finish", ({ request, response }) => {
  if (request.method === "POST" && request.url === "/v1/traces") {
    requests.push({ status: response.statusCode, type: request.headers["content-type"] });
  }
});
const studio = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: randomBytes(32).toString("hex") });
const endpoint = "http://127.0.0.1:" + studio.port + "/v1/traces";
const sources = { strands: ["AGENT","TOOL"], langgraph: ["CHAIN","CHAIN","TOOL"], openai: ["CHAIN","CHAIN","TOOL"] };
const projects = [];
const conversations = new Set();

async function exercise(project, expected) {
  const scope = { workspace, agent, project };
  const credential = join(root, project + ".lease"), output = join(root, project + ".json");
  const issuer = await promisify(execFile)(process.execPath, [cli, "observe", "otel-setup", "lease-file", "--agent", agent,
    "--project", project, "--synthetic", "--link-sessions", "--out", credential], { cwd: workspace, timeout: 90000 });
  assert.equal(JSON.parse(issuer.stdout).linkSessions, true);
  const since = Date.now(), before = requests.length;
  try {
    const [executable, ...args] = [...isolation, python, "-I", "-B", fixture, project, credential, output];
    await promisify(execFile)(executable, args, { cwd: root, timeout: 90000, env: {
      PATH: path, HOME: root, TMPDIR: root, AWS_EC2_METADATA_DISABLED: "true", NO_PROXY: "localhost,127.0.0.1,::1",
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: endpoint, OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
      OTEL_RESOURCE_ATTRIBUTES: "session.id=synthetic-source-session", OTEL_METRICS_EXPORTER: "none", OTEL_LOGS_EXPORTER: "none",
    } });
  } catch {
    // Never pass an SDK error through to CI. It can include HTTP credentials.
    throw Error(project + " did not complete. Check package versions and the local network sandbox.");
  } finally { unlinkSync(credential); }
  const sent = JSON.parse(readFileSync(output, "utf8"));
  const responses = requests.slice(before);
  assert(responses.length && responses.every(r => r.type === "application/x-protobuf" && r.status === 200));
  const rows = listProjectedSpans(workspace, { agentId: agent, projectId: project }).spans;
  assert.deepEqual(rows.map(r => r.kind).sort(), expected);
  assert.equal(rows.length, sent.length);
  assert.equal(new Set(sent.map(s => s.traceId + s.spanId)).size, rows.length);
  assert(!JSON.stringify(rows).includes("synthetic-source-session"));
  for (const { traceId, spanId, parentSpanId } of sent) {
    const row = rows.find(r => r.traceId === traceId && r.spanId === spanId);
    assert(row && row.parentSpanId === parentSpanId && row.sessionId);
    assert(row.trustTier === "SELF_REPORTED" && row.trafficClass === "synthetic_example");
    const receipt = firstTraceReceipt({ ...scope, trace: traceId, span: spanId, since, synthetic: true, fingerprint });
    assert(receipt?.anchored && receipt.receiptId === row.eventId);
    assert(row.sourceSession?.digest && row.sourceSession.digest === rows[0].sourceSession.digest);
  }
  const { stdout } = await promisify(execFile)(process.execPath, [cli, "trace", "spans", "--agent", agent, "--project", project,
    "--conversation", rows[0].sourceSession.digest], { cwd: workspace, timeout: 90000 });
  assert.deepEqual(JSON.parse(stdout).spans, rows);
  conversations.add(rows[0].sourceSession.digest);
  projects.push({ project, responses, sent, rows });
  console.log(project, rows.length, "verified synthetic receipts");
}

try {
  for (const [project, expected] of Object.entries(sources)) await exercise(project, expected);
  assert.equal(conversations.size, projects.length);
  const output = join(root, "report.json");
  writeFileSync(output, JSON.stringify({ fingerprint, projects }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  console.log("Local report", output);
} finally { await studio.close(); }
