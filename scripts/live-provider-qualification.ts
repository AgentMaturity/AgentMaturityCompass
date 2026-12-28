import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { discoverNativeProviders, nativeRouteFor, paramsFor } from "../src/cli-agent-options.js";
import { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime, type LlmCallSpec, type PreparedCall } from "../src/llm/adapter/llmRuntime.js";
import { fetchTransport, type HttpTransport } from "../src/llm/adapter/transport.js";
import type { StructuredResult } from "../src/llm/adapter/structuredOutput.js";
import { SessionService } from "../src/session/sessionService.js";
import { initWorkspace } from "../src/workspace.js";
import { lockVault } from "../src/vault/vault.js";

const routes = discoverNativeProviders().providers.filter(p => p.modelSelection === "explicit-required");
const local = new Set(["ollama", "llamacpp", "vllm", "lmstudio"]);
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1sAAAAASUVORK5CYII=";
type Settings = { model: string; ceilingMicroUsd: number; expiresAt: string; azureOrigin?: string };
type Outcome = "missing-key" | "missing-settings" | "budget-refused" | "request-failed" | "verified";
type Checks = {
  text: "not-run" | "different-reply" | "incomplete" | "verified";
  structured: "not-run" | "valid" | "wrong-value" | Extract<StructuredResult, { ok: false }>["reason"];
  structuredAttempts: number;
};
type Row = Checks & { route: string; time: string; result: "pass" | "fail"; reason: Outcome; attempts: number; image: boolean };

export function canaryBudget(maxMicroUsd: number) {
  if (!Number.isSafeInteger(maxMicroUsd) || maxMicroUsd <= 0) throw Error("Set a positive total cap in integer microdollars");
  let reserved = 0;
  return (settings: Settings, origin: string, request: { url: string; body: Buffer }, now: number) => {
    const cost = settings.ceilingMicroUsd;
    if (!Number.isSafeInteger(cost) || cost <= 0 || cost > maxMicroUsd - reserved || request.body.length > 65536 ||
        new URL(request.url).origin !== origin || !(Date.parse(settings.expiresAt) > now)) throw Error("Uncovered request");
    reserved += cost;
    return reserved;
  };
}

class RecordedProbe extends LlmRuntime {
  readonly calls: PreparedCall[] = [];
  override prepare(spec: LlmCallSpec) {
    const call = super.prepare(spec);
    this.calls.push(call);
    return call;
  }
}

// One fixed question. No model-suggested operations, arbitrary URLs, response bodies or provider diagnostics are exported.
async function probe(route: string, settings: Settings, key: string, image: boolean, checks: Checks,
  transport: (request: Parameters<HttpTransport>[0], origin: string) => ReturnType<HttpTransport>) {
  const azure = route === "azure-openai";
  if (azure && !/^https:\/\/[a-z0-9-]+\.openai\.azure\.com(?:\/openai)?$/.test(settings.azureOrigin ?? "")) return false;
  const config = nativeRouteFor(route, { maxRetries: "0", ...(local.has(route) ? {} : { credential: "CANARY_KEY" }),
    ...(azure ? { baseUrl: settings.azureOrigin! } : {}) }, settings.model);
  const origin = new URL(config.baseUrl).origin;
  const registry = new AdapterRegistry();
  registry.register(config);
  const workspace = mkdtempSync(join(tmpdir(), "amc-live-probe-"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  const credentials = new LocalCredentialsService({ projectDir: null, workspace, homeDir: join(workspace, "empty"),
    env: { CANARY_KEY: key }, includeDotenv: false, watch: false });
  const session = new SessionService(workspace);
  let closed = false;
  try {
    const runtime = new RecordedProbe({ session, registry, credentials, transport: request => {
      if (new URL(request.url).origin !== origin) throw Error("Changed origin");
      return transport({ ...request, redirect: "error" }, origin);
    } });
    session.open({ agentId: "default", harnessVersion: "provider-canary", compositionDigest: "canary", policyDigest: "canary" });
    const system = session.recordSystemPrompt("Follow the requested response format. Use the supplied function when offered.");
    session.startTurn({ trigger: "user" });
    session.recordUserMessage("Reply with the word ready.");
    if (image) session.recordUserAttachment({ kind: "image", filename: "pixel.png", mimeType: "image/png", content: Buffer.from(pixel, "base64") });
    session.startStep();
    const spec = { providerId: route, model: settings.model, params: paramsFor(route, 128), tools: null,
      systemPromptEventId: system.eventId, signal: AbortSignal.timeout(90000) };
    const text = runtime.prepare(spec);
    checks.text = "incomplete";
    let answer = "";
    for await (const chunk of text.stream()) if (chunk.type === "block-end" && chunk.block.kind === "text" && answer.length <= 64)
      answer += chunk.block.text.slice(0, 65);
    if (text.settled?.failure || text.settled?.assembly.finishReason?.kind !== "stop") return false;
    if (answer.length > 64 || !/^ready[.!]?$/i.test(answer.trim())) {
      checks.text = "different-reply";
      return false;
    }
    checks.text = "verified";
    session.recordUserMessage("Now use amc_output once with the boolean property ready set to true.");
    const output = await runtime.structured(spec, { type: "object", properties: { ready: { type: "boolean" } }, required: ["ready"], additionalProperties: false });
    checks.structuredAttempts = output.attempts;
    checks.structured = !output.ok ? output.reason : output.value.ready === true ? "valid" : "wrong-value";
    if (checks.structured !== "valid") return false;
    let inputTokens = 0, outputTokens = 0;
    for (const call of runtime.calls) {
      const usage = call.settled?.assembly.usage;
      if (!usage || call.settled?.failure || usage.inputTokens <= 0 || usage.outputTokens <= 0) return false;
      inputTokens += usage.inputTokens;
      outputTokens += usage.outputTokens;
    }
    session.endStep({ stopReason: "tool_calls", usage: { inputTokens, outputTokens, cacheRead: null, cacheWrite: null } });
    session.endTurn({ reason: "complete" });
    session.sealTurn();
    session.close({ reason: "canary-finished" });
    closed = true;
    return true;
  } finally {
    if (!closed) session.disposeWithoutClosing();
    credentials.close();
    lockVault(workspace);
  }
}

export async function qualify(settings: Record<string, Settings>, keys: Record<string, string>, cap: number, now = Date.now(),
  transport: HttpTransport = fetchTransport): Promise<Row[]> {
  const admit = canaryBudget(cap);
  const rows: Row[] = [];
  for (const { providerId: route, capabilities } of routes) {
    const config = settings[route], key = keys[route];
    const image = capabilities?.features["image-input"] === "supported";
    const checks: Checks = { text: "not-run", structured: "not-run", structuredAttempts: 0 };
    let attempts = 0, denied = false;
    let reason: Outcome = "request-failed";
    if (!config?.model?.trim()) reason = "missing-settings";
    else if (!local.has(route) && !key?.trim()) reason = "missing-key";
    else {
      try {
        const passed = await probe(route, config, local.has(route) ? "" : key!, image, checks, async (request, origin) => {
          try {
            if (attempts >= 3) throw Error("Attempt limit");
            admit(config, origin, request, Date.now());
          } catch { denied = true; throw Error("Refused"); }
          attempts++;
          return transport(request);
        });
        if (passed && !denied) reason = "verified";
      } catch { /* Never include vendor exceptions, request bodies or credential values in an artifact. */ }
      if (denied) reason = "budget-refused";
    }
    rows.push({ route, image, time: new Date(now).toISOString(), attempts, result: reason === "verified" ? "pass" : "fail", reason, ...checks });
  }
  return rows;
}

export function renderLiveMatrix(rows: Row[], now = Date.now()) {
  if (rows.length !== routes.length) throw Error("Incomplete matrix");
  const lines = routes.map(({ providerId }) => {
    const matches = rows.filter(row => row.route === providerId);
    const row = matches[0];
    const age = now - Date.parse(row?.time ?? "");
    if (matches.length !== 1 || !row || !(age >= 0 && age <= 7 * 86400000)) throw Error("Missing or stale row");
    if ((row.result === "pass") !== (row.reason === "verified") ||
        (row.result === "pass" && (row.text !== "verified" || row.structured !== "valid" ||
          ![1, 2].includes(row.structuredAttempts) || row.attempts !== row.structuredAttempts + 1)))
      throw Error("Inconsistent live route check");
    return `| ${providerId} | ${row.result} | ${row.time} | ${row.reason} | ${row.attempts} | ${row.text} | ${row.structured} | ${row.structuredAttempts} | ${row.image ? "required" : "outside contract"} |`;
  });
  return ["## Live native route checks", "", "A pass requires the word “ready”, a normal stop, reported usage and one valid function reply with ready set to true. A malformed reply gets one retry. Requests count network calls. Schema attempts count prepared calls, even if a cost limit stops them. The image column shows which routes require an attachment.", "",
    "| Route | Result | UTC | Status | Requests | Text | Structured reply | Schema attempts | Image input |",
    "|---|---|---|---|---:|---|---|---:|---|", ...lines, ""].join("\n");
}

async function main() {
  const target = process.argv[2];
  if (!target) throw Error("Output directory required");
  const config = JSON.parse(process.env.AMC_CANARY_SETTINGS || "{}");
  const keys = JSON.parse(process.env.AMC_CANARY_KEYS || "{}");
  const cap = Number(process.env.AMC_CANARY_CAP_MICRO_USD);
  delete process.env.AMC_CANARY_KEYS;
  const home = mkdtempSync(join(tmpdir(), "amc-canary-home-"));
  process.env.AMC_HOME = home;
  process.env.AMC_CONTROL_CHECKPOINT_DIR = join(home, "checkpoints");
  process.env.AMC_VAULT_PASSPHRASE = randomUUID();
  const rows = await qualify(config, keys, cap);
  const matrix = readFileSync("docs/providers/CAPABILITY_MATRIX.md", "utf8").replace(
    /- Live provider: not run\..*/, "- The contract table is fixture-only. See the separate live results at the end.");
  const artifacts = { "CAPABILITY_MATRIX.md": matrix + "\n" + renderLiveMatrix(rows),
    "live.json": JSON.stringify({ revision: process.env.GITHUB_SHA ?? null, capMicroUsd: cap, rows }, null, 2) + "\n" };
  mkdirSync(target, { recursive: true });
  for (const [file, data] of Object.entries(artifacts)) {
    if (Object.values(keys).some(key => typeof key === "string" && key.length > 0 && data.includes(key))) throw Error("Unsafe output");
    writeFileSync(join(target, file), data, { flag: "wx", mode: 0o600 });
  }
  if (rows.some(row => row.result !== "pass")) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error("Provider checks require valid route settings, isolated keys and a positive spending limit."); process.exitCode = 1; });
}
