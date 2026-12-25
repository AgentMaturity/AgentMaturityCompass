/**
 * HP-22: with no organisation floor installed, every decision is the one base f5677e4a7 took.
 *
 * The corpus covers the default, `--coding` and `--regulated` starters and one deliberately loose workspace: every
 * native and hook-control tool name x action class x mode through the governed-call decision, the native approval
 * gate's inputs, fallback-route admission and the session trust verdict. `tests/fixtures/managed/no-layer-baseline.json`
 * was recorded by this file on f5677e4a7 (AMC_RECORD_MANAGED_BASELINE=1) before any HP-22 source change; every later
 * build must reproduce it exactly. The organisation folder does not exist on a test machine, so the real loader is used.
 *
 * Receipts (review L9): with no floor, each workspace's effective-policy receipt must equal the base receipt plus exactly
 * three things: `managedFloor: null`, the `managed-floor` guard label right after `compiled-policy`, and after it the
 * `agent-rules` label of the stricter rules of one agent (none is saved here, so that guard decides nothing).
 * `tests/fixtures/managed/no-layer-receipts.json` holds the base receipts. It was written by this file after HP-22 with
 * the additions of HP-22 taken out (AMC_RECORD_MANAGED_RECEIPTS=1), because the receipt builder and the guard list differed
 * from base by exactly those two (git diff f5677e4a7 -- src/policy/effectivePolicyReceipt.ts src/agent/agentToolset.ts).
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { agentToolset } from "../src/agent/agentToolset.js";
import { isGated, type ToolApprovalGateOptions } from "../src/agent/approvalGate.js";
import { buildEffectivePolicyReceipt } from "../src/policy/effectivePolicyReceipt.js";
import { loadActiveCompiledPolicy } from "../src/catalog/compiler/activate.js";
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES } from "../src/agent/nativeToolCapabilities.js";
import { RouteFailover, type FailoverContext, type RouteAttempt } from "../src/agent/routeFailover.js";
import type { LoopRoute } from "../src/agent/stepRunner.js";
import { approvalModeGatedClasses, APPROVAL_MODES } from "../src/approvals/approvalModes.js";
import { ACTION_CLASSES } from "../src/governor/actionCatalog.js";
import { LlmError } from "../src/llm/llmFailure.js";
import type { SettledStream } from "../src/llm/adapter/streamRecorder.js";
import { workspaceTrustVerdict } from "../src/security/workspaceTrust.js";
import type { SessionService } from "../src/session/sessionService.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import { starterToolsText } from "../src/setup/startingRules.js";
import { governedCallDenial } from "../src/tools/guards/governedCallDecision.js";
import { signToolsConfig } from "../src/toolhub/toolhubValidators.js";
import type { EvidenceEvent } from "../src/types.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const BASELINE = resolve("tests/fixtures/managed/no-layer-baseline.json");
const RECEIPTS = resolve("tests/fixtures/managed/no-layer-receipts.json");
const OWNER = { username: "floor-owner", password: "floor-owner-password" };
const KINDS = ["default", "coding", "regulated", "loose"] as const;
const NAMES = [...new Set([...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES].map(tool => tool.name)),
  "process.spawn", "http.fetch", "git.commit", "not.declared"];
const MODES = ["EXECUTE", "SIMULATE"] as const;
const roots: string[] = [];
const workspaces = new Map<string, string>();

function makeWorkspace(kind: (typeof KINDS)[number]): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `amc-hp22-${kind}-`)));
  roots.push(root);
  initWorkspace({ workspacePath: root, agentId: "default" });
  if (kind === "coding" || kind === "regulated") applyStarterProfile(root, kind, OWNER);
  // Use the recorded coding and regulated lists. Only coding offered spill reads.
  const recordedList = (webHosts: readonly string[]): void => {
    writeFileSync(join(root, ".amc", "tools.yaml"), starterToolsText({ webHosts, spillRead: kind !== "regulated", before: true }));
    signToolsConfig(root);
  };
  if (kind === "coding" || kind === "regulated") recordedList([]);
  if (kind === "loose") {
    // A workspace that signs its own permissive tools policy: a shell with network egress and the web tools.
    applyStarterProfile(root, "coding", OWNER, ["example.com"]);
    recordedList(["example.com"]);
    const path = join(root, ".amc", "tools.yaml");
    const doc = YAML.parse(readFileSync(path, "utf8")) as { tools: { allowedTools: { name: string; nativeSandbox?: Record<string, unknown> }[] } };
    const tools = doc.tools.allowedTools.map(tool => tool.name === "bash"
      ? { ...tool, nativeSandbox: { ...tool.nativeSandbox, egress: { allowHosts: ["example.com"] } } } : tool);
    writeFileSync(path, YAML.stringify({ ...doc, tools: { ...doc.tools, allowedTools: tools } }));
    signToolsConfig(root);
  }
  return root;
}

/** Paths and generated ids vary per run; the decision does not. */
function normal(text: string, root: string): string {
  return text.split(root).join("<ws>").replace(/[0-9a-f]{64}/g, "<sha256>");
}

function governedCorpus(kind: string): Record<string, string | null> {
  const root = workspaces.get(kind)!;
  const out: Record<string, string | null> = {};
  for (const name of NAMES) for (const actionClass of ACTION_CLASSES) for (const requestedMode of MODES) {
    const denial = governedCallDenial(root, { name, agentId: "default", actionClass, arguments: { path: "notes.txt" }, requestedMode });
    out[`${name}|${actionClass}|${requestedMode}`] = denial === null ? null : normal(`${denial.label}: ${denial.reason}`, root);
  }
  return out;
}

function gateCorpus(): Record<string, boolean> {
  const options: [string, Partial<ToolApprovalGateOptions>][] = [
    ["all", {}],
    ["bash-only", { toolNames: ["bash"] }],
    ...APPROVAL_MODES.map((mode): [string, Partial<ToolApprovalGateOptions>] => [`mode-${mode}`, { gatesClasses: approvalModeGatedClasses(mode) ?? new Set(), exemptToolNames: ["ask_user"] }])
  ];
  const out: Record<string, boolean> = {};
  for (const [label, option] of options) for (const name of NAMES) for (const actionClass of [...ACTION_CLASSES, null]) {
    out[`${label}|${name}|${actionClass}`] = isGated({ actionClass: "WRITE_HIGH", riskTier: "high", ...option }, name, actionClass);
  }
  return out;
}

/** The fallback routes a 503 on the first route moves through, as the failover's admission decides them. */
async function failoverCorpus(root: string): Promise<string[][]> {
  const rows: EvidenceEvent[] = [];
  let id = 0;
  const push = (event_type: string, meta: Record<string, unknown>): string => {
    rows.push({ id: `r${(id += 1)}`, session_id: "s", event_type, meta_json: JSON.stringify(meta) } as EvidenceEvent);
    return `r${id}`;
  };
  const session = { workspace: root, readEvents: () => rows,
    recordProjectedEvidence: (row: { meta: Record<string, unknown> }) => ({ eventId: push("audit", row.meta) }) } as unknown as SessionService;
  const route = (providerId: string, model: string): LoopRoute => ({ providerId, model, params: {} });
  const origins: Record<string, string> = { anthropic: "https://api.anthropic.com", openai: "https://api.openai.com", local: "http://127.0.0.1:11434" };
  const attempt: RouteAttempt = async (target, handOver) => {
    if (target.providerId !== "anthropic") {
      push("request/header", { providerId: target.providerId, model: target.model });
      return { outcomeEventId: "ok", failure: null, assembly: {} } as unknown as SettledStream;
    }
    const header = push("request/header", { providerId: target.providerId, model: target.model });
    const failure = push("request/failure", { outcome: "failed", headerEventId: header, httpStatus: 503, blocks: [], failure: { code: "SERVER" } });
    handOver({ outcomeEventId: failure, headerEventId: header });
    throw new LlmError("unavailable", "SERVER", { status: 503 });
  };
  const ctx: FailoverContext = { session, turn: 1, step: 1, signal: new AbortController().signal, notify: () => undefined, noteFinalFailure: () => undefined,
    llm: { prepare: () => { throw new Error("unused"); }, pin: input => ({ ...input, baseUrl: origins[input.providerId]!,
      adapter: { envelope: () => ({ url: `${origins[input.providerId]!}/v1/messages` }) } }) as never } };
  const failover = new RouteFailover(route("anthropic", "claude-x"), [route("openai", "gpt-5"), route("local", "llama")]);
  await failover.dispatch(route("anthropic", "claude-x"), attempt, ctx);
  return rows.filter(row => row.event_type === "audit").map(row => {
    const meta = JSON.parse(row.meta_json) as { decision: string; to?: { providerId: string }; reason?: string };
    return [meta.decision, meta.to?.providerId ?? meta.reason ?? ""];
  });
}

beforeAll(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "hp22-floor-passphrase");
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(mkdtempSync(join(tmpdir(), "amc-hp22-ckpt-")), "checkpoints"));
  for (const kind of KINDS) workspaces.set(kind, makeWorkspace(kind));
}, 120_000);

afterAll(() => {
  for (const root of roots) {
    try { lockVault(root); } catch { /* not unlocked */ }
    rmSync(root, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

/** The receipt a session in this workspace would write now, without the per-run fields. */
function receiptOf(root: string): Record<string, unknown> {
  const toolset = agentToolset({ workspace: root, agentId: "default", sessionId: "corpus-session" });
  try {
    const labels = toolset.registry.guardLabelsFor({ agentId: "default" } as never);
    const { receiptId: _id, issuedAt: _at, workspaceId: _ws, sessionId: _s, ...rest } = buildEffectivePolicyReceipt({ workspace: root, sessionId: "corpus-session",
      agentId: "default", policy: loadActiveCompiledPolicy(root), guardLabels: labels, managedFloor: null });
    return rest;
  } finally {
    toolset.close();
  }
}

describe("no organisation floor: decisions identical to base f5677e4a7", () => {
  it("writes the base receipt plus managedFloor: null, the managed-floor label and the agent-rules label, nothing else", () => {
    const strip = (receipt: Record<string, unknown>) => {
      const { managedFloor, ...rest } = receipt;
      expect(managedFloor).toBeNull();
      const labels = rest.guardLabels as string[];
      expect(labels.slice(0, 3)).toEqual(["compiled-policy", "managed-floor", "agent-rules"]);
      return { ...rest, guardLabels: labels.filter(label => label !== "managed-floor" && label !== "agent-rules") };
    };
    const now = Object.fromEntries(KINDS.map(kind => [kind, strip(receiptOf(workspaces.get(kind)!))]));
    if (process.env.AMC_RECORD_MANAGED_RECEIPTS === "1") writeFileSync(RECEIPTS, `${JSON.stringify(now, null, 1)}\n`);
    expect(now).toEqual(JSON.parse(readFileSync(RECEIPTS, "utf8")) as unknown);
  }, 60_000);

  it("reproduces the recorded corpus", async () => {
    const corpus: Record<string, unknown> = { gate: gateCorpus() };
    for (const kind of KINDS) {
      const root = workspaces.get(kind)!;
      const verdict = workspaceTrustVerdict(root);
      corpus[kind] = { governed: governedCorpus(kind), failover: await failoverCorpus(root),
        trust: verdict.state === "trusted" ? `${verdict.state}/${verdict.reason}` : verdict.state };
    }
    if (process.env.AMC_RECORD_MANAGED_BASELINE === "1") writeFileSync(BASELINE, `${JSON.stringify(corpus, null, 1)}\n`);
    // These tools are absent from the recorded lists. Pin every mode
    // and class to the existing unlisted-tool decisions without rewriting the historical fixture.
    const recorded = JSON.parse(readFileSync(BASELINE, "utf8")) as {
      gate: Record<string, boolean> } & Record<typeof KINDS[number], { governed: Record<string, string | null> }>;
    const unlisted = ["memory_search", "folder_read", "amc_look"];
    for (const [key, value] of Object.entries(recorded.gate)) {
      if (key.includes("|not.declared|")) for (const tool of unlisted) recorded.gate[key.replace("|not.declared|", `|${tool}|`)] = value;
    }
    // Refuse gates the same classes as default. The answer differs after the gate.
    for (const [key, value] of Object.entries(recorded.gate)) {
      if (key.startsWith("mode-default|")) recorded.gate[key.replace("mode-default|", "mode-refuse|")] = value;
    }
    for (const kind of KINDS) for (const [key, reason] of Object.entries(recorded[kind].governed)) {
      if (key.startsWith("not.declared|")) {
        expect(reason).not.toBeNull();
        for (const tool of unlisted) recorded[kind].governed[key.replace("not.declared", tool)] = reason!.replace("not.declared", tool);
      }
    }
    // One question for a start in the background: job_start does not ask where the bash inside it asks. A rule that wants a
    // person's yes then waits for that bash, so a later guard names why job_start is refused in these workspaces.
    for (const key of Object.keys(recorded.gate)) {
      if (key.includes("|job_start|") && recorded.gate[key.replace("|job_start|", "|bash|")] === true) recorded.gate[key] = false;
    }
    for (const kind of ["coding", "loose"] as const) for (const actionClass of ["WRITE_LOW", "WRITE_HIGH"]) {
      const { governed } = recorded[kind];
      governed[`job_start|${actionClass}|EXECUTE`] = governed[`job_start|${actionClass}|SIMULATE`]!;
    }
    expect(corpus).toEqual(recorded);
  }, 180_000);
});
