import { mkdtempSync, rmSync, realpathSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import {
  initPresets,
  presetsPath,
  preparePresetsAsync,
  readPresets,
  resolvePreset,
  savePresets
} from "../src/presets/agentPresets.js";

/**
 * Agent presets (plan P6.3): "a preset composes a per-session agent".
 *
 * A preset names a model, a tool mode, an approval gate and a delegation
 * posture -- which is to say it decides what an agent may do. That makes
 * `.amc/agents.yaml` a policy surface, signed and fail-closed like
 * `.amc/tools.yaml`, `.amc/adapters.yaml` and `.amc/schedules.yaml`. Otherwise
 * anyone who can write a file can compose an agent with capabilities nobody
 * granted.
 */
const PASS = "agent-presets-test-passphrase";
const dirs: string[] = [];

it("previews, approves and runs a local preset and clones it without changing its tools", () => {
  const cwd = workspace();
  const cli = (...args: string[]) => {
    const result = spawnSync(process.execPath, [resolve("dist/cli.js"), ...args], { cwd, encoding: "utf8", timeout: 30000 });
    expect(result.status, result.stderr + result.stdout).toBe(0);
    return result.stdout;
  };
  const propose = ["agent", "add", "--preset", "writer", "--description", "Draft release notes"];
  const preview = JSON.parse(cli(...propose));
  expect(preview).toMatchObject({ approved: false, preset: { id: "writer", providerId: "stub", tools: "none" } });
  expect(resolvePreset(cwd, "writer").ok).toBe(false);
  cli(...propose, "--approve-preset", preview.digest);
  expect(resolvePreset(cwd, "writer").ok).toBe(true);
  expect(cli("agent-loop", "run", "hello", "--preset", "writer", "--trust-workspace")).toMatch(/stub|session/i);
  const clone = ["agent", "add", "--preset", "copy", "--clone-preset", "writer"];
  const second = JSON.parse(cli(...clone));
  cli(...clone, "--approve-preset", second.digest);
  expect(resolvePreset(cwd, "copy")).toMatchObject({ ok: true, preset: { ...preview.preset, id: "copy" } });
}, 180000);

it("refuses widened proposals, changed approvals and stale signed sources", async () => {
  const cwd = workspace();
  const { reviewPresetProposal } = await import("../src/presets/presetProposals.js");
  const input = { id: "reader", description: "Read only" };
  const preview = await reviewPresetProposal(cwd, input);
  await expect(reviewPresetProposal(cwd, { ...input, tools: "workspace", approve: preview.digest })).rejects.toThrow();
  await expect(reviewPresetProposal(cwd, { ...input, description: "Changed", approve: preview.digest })).rejects.toThrow(/changed/);
  savePresets(cwd, [reviewer()]);
  await expect(reviewPresetProposal(cwd, { ...input, approve: preview.digest })).rejects.toThrow(/changed/);
  expect(resolvePreset(cwd, "reader").ok).toBe(false);
});
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function workspace(): string {
  process.env["AMC_VAULT_PASSPHRASE"] = PASS;
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-presets-")));
  dirs.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  initPresets(dir);
  return dir;
}

const reviewer = (over: Record<string, unknown> = {}) => ({
  id: "reviewer",
  description: "a read-only reviewer",
  model: "claude-opus-4-6",
  providerId: "anthropic",
  maxSteps: 8,
  tools: "workspace",
  ...over
});

it("runs a signed A4 selection under its reviewed approval policy and refuses a changed policy", async () => {
  const { initApprovalPolicy } = await import("../src/approvals/approvalPolicyEngine.js");
  const { initBudgets } = await import("../src/budgets/budgets.js");
  const { writeRuntimeFirewallPolicy } = await import("../src/runtime/firewall.js");
  const { defaultToolsConfig } = await import("../src/toolhub/toolsSchema.js");
  const { initToolsConfig, loadVerifiedToolsConfigSnapshot } = await import("../src/toolhub/toolhubValidators.js");
  const { STUB_PROVIDER_MODEL } = await import("../src/agent/stubProvider.js");
  const { openLedger } = await import("../src/ledger/ledger.js");
  const { readEventPayload } = await import("../src/session/eventPayload.js");
  const { parseToolSchemas } = await import("../src/llm/request/requestSources.js");
  const cwd = workspace();
  const config = defaultToolsConfig();
  config.tools.allowedTools = [
    { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./workspace/**"] } },
    { name: "fs.write", actionClass: "WRITE_LOW", allow: { paths: ["./workspace/**"] } }
  ];
  initToolsConfig(cwd, config);
  initBudgets(cwd, "default");
  initApprovalPolicy(cwd);
  writeRuntimeFirewallPolicy({ workspace: cwd, mode: "observe" });
  const toolsDigest = loadVerifiedToolsConfigSnapshot(cwd).digestSha256;
  const preset = reviewer({ providerId: "stub", model: STUB_PROVIDER_MODEL, toolNames: ["fs.read"], toolsDigest, approveTools: "WRITE_HIGH" });
  savePresets(cwd, [preset]);
  const run = (...args: string[]) => spawnSync(process.execPath, [resolve("dist/cli.js"), "agent-loop", "run", "hello",
    "--preset", "reviewer", "--trust-workspace", ...args], { cwd, encoding: "utf8", timeout: 45_000 });
  const first = run();
  expect(first.status, first.stderr + first.stdout).toBe(0);
  expect(first.stderr + first.stdout).toContain("tool writes are scoped to: (nothing)");
  expect(first.stderr + first.stdout).toContain("This selection does not include a shell");
  expect(first.stderr + first.stdout).not.toMatch(/shell commands run inside|shell runs UNCONFINED/);
  const changedGate = run("--approval-mode", "accept-edits");
  expect(changedGate.status, changedGate.stderr).toBe(1);
  expect(changedGate.stderr).toMatch(/reviewed approval/i);
  config.tools.allowedTools.pop();
  initToolsConfig(cwd, config);
  const stale = run();
  expect(stale.status, stale.stderr).toBe(1);
  expect(stale.stderr).toMatch(/reviewed (native tool selection|signed workspace policy)/i);
  const ledger = openLedger(cwd, { readonly: true });
  try {
    const requests = ledger.getAllEvents().filter(row => row.event_type === "request/tools");
    expect(requests).toHaveLength(1);
    const payload = readEventPayload(cwd, requests[0]!, { maxBytes: 4_000_000 });
    if (payload.status !== "ok") throw new Error("Missing signed tool list");
    expect(parseToolSchemas(payload.bytes)?.map(t => t.name)).toEqual(["fs.read"]);
  } finally { ledger.close(); }
}, 180_000);

describe("the file that composes agents is signed", () => {
  it("reads presets from a signed file", () => {
    const dir = workspace();
    savePresets(dir, [reviewer()]);

    const read = readPresets(dir);

    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.presets.map((p) => p.id)).toEqual(["reviewer"]);
  });

  it("composes NOTHING when the signature does not verify", () => {
    // Fail closed, for the same reason schedules do: an edited preset file is an
    // agent somebody could have given tools, delegation or a weaker approval
    // gate, and "I cannot verify who authorised this" does not mean "run it".
    const dir = workspace();
    savePresets(dir, [reviewer()]);
    const path = presetsPath(dir);
    writeFileSync(path, `${readFileSync(path, "utf8")}\n# tampered\n`, "utf8");

    const read = readPresets(dir);

    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.reason).toMatch(/signature/i);
  });
});

describe("a preset is refused rather than half-understood", () => {
  it("refuses an unknown field instead of ignoring it", () => {
    // THE property that matters most here. A typo'd `deligate: true` that is
    // silently dropped gives an operator a preset which does not do what it
    // plainly says, and nothing anywhere reports the difference.
    const dir = workspace();

    expect(() => savePresets(dir, [reviewer({ deligate: true })])).toThrow(/deligate/);
  });

  it("refuses a tools mode it does not have", () => {
    const dir = workspace();
    expect(() => savePresets(dir, [reviewer({ tools: "everything" })])).toThrow(/everything/);
  });

  it("refuses a delegation scope that is not an action class", () => {
    const dir = workspace();
    expect(() => savePresets(dir, [reviewer({ delegate: { enabled: true, scope: ["read_only"] } })]))
      .toThrow(/read_only/);
  });
});

describe("resolving a preset into a composition", () => {
  it("returns the preset's settings", () => {
    const dir = workspace();
    savePresets(dir, [reviewer({ maxSteps: 3, persona: "You review code." })]);

    const resolved = resolvePreset(dir, "reviewer");

    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.preset.model).toBe("claude-opus-4-6");
    expect(resolved.preset.maxSteps).toBe(3);
    expect(resolved.preset.persona).toBe("You review code.");
  });

  it("names what the operator does have when the preset is unknown", () => {
    const dir = workspace();
    savePresets(dir, [reviewer()]);

    const resolved = resolvePreset(dir, "auditor");

    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.reason).toContain("auditor");
    expect(resolved.reason, "and says what there is").toContain("reviewer");
  });

  it("says so when no presets are defined at all", () => {
    const dir = workspace();
    const resolved = resolvePreset(dir, "reviewer");

    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.reason).toMatch(/no presets/i);
  });
});

describe("a preset carries a delegation posture", () => {
  it("keeps an explicit scope and depth", () => {
    const dir = workspace();
    savePresets(dir, [reviewer({ delegate: { enabled: true, scope: ["READ_ONLY"], maxDepth: 1 } })]);

    const resolved = resolvePreset(dir, "reviewer");
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.preset.delegate?.enabled).toBe(true);
    expect(resolved.preset.delegate?.scope).toEqual(["READ_ONLY"]);
    expect(resolved.preset.delegate?.maxDepth).toBe(1);
  });

  it("defaults to not delegating", () => {
    // The capability that spends an operator's budget on agents they did not
    // start is not something a preset gets by omission.
    const dir = workspace();
    savePresets(dir, [reviewer()]);

    const resolved = resolvePreset(dir, "reviewer");
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.preset.delegate?.enabled ?? false).toBe(false);
  });
});


describe("signed model compaction policy", () => {
  it("round-trips compaction overrides through existing async policy signing", async () => {
    const dir = workspace();
    const compaction = { keepRecentSteps: 4, modelOverrides: [{ providerId: "anthropic", model: "claude-opus-4-6", reserveTokens: 24000 }] };
    (await preparePresetsAsync(dir, [reviewer({ compaction })])).publish();
    const read = resolvePreset(dir, "reviewer");
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.preset.compaction).toEqual(compaction);
    const path = presetsPath(dir);
    writeFileSync(path, readFileSync(path, "utf8").replace("24000", "1"));
    expect(readPresets(dir).ok).toBe(false);
  });

  it.each([
    { reserveTokens: -1 }, { reserveTokens: 1.5 }, { keepRecentTokens: 20000 },
    { contextWindowTokens: 10000, reserveTokens: 10000 },
    { modelOverrides: [{ providerId: "anthropic", model: "claude-opus-4-6", unknownSetting: true }] },
    { modelOverrides: [{ providerId: "anthropic", model: "claude-opus-4-6" }, { providerId: "anthropic", model: "claude-opus-4-6" }] }
  ])("refuses malformed signed compaction policy %j", compaction => {
    const dir = workspace();
    expect(() => savePresets(dir, [reviewer({ compaction })])).toThrow();
  });
});

describe("signed fallback routes (HP-09)", () => {
  it("round-trips an ordered list and refuses a repeated provider, an empty list or an unknown field", () => {
    const dir = workspace();
    const fallbacks = [{ providerId: "openai", model: "gpt-x" }, { providerId: "ollama", model: "llama", baseUrl: "http://127.0.0.1:11434" }];
    savePresets(dir, [reviewer({ fallbacks })]);
    const read = readPresets(dir);
    expect(read.ok && read.presets[0]?.fallbacks).toEqual(fallbacks);
    expect(() => savePresets(dir, [reviewer({ fallbacks: [{ providerId: "anthropic", model: "other" }] })])).toThrow(/a provider the preset does not already name/);
    expect(() => savePresets(dir, [reviewer({ fallbacks: [] })])).toThrow();
    expect(() => savePresets(dir, [reviewer({ fallbacks: [{ providerId: "openai", model: "x", apiKey: "sk-no" }] })])).toThrow(/apiKey|unrecognized/i);
  });
});
