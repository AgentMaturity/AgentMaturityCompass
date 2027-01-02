/**
 * T-158: a reference-agent run is never mistakable for a live-provider run. Each agent runs through `amc eval suite run`
 * in process; the only seam is the stub route's transport, which the runner takes for the stub provider alone. The output
 * names the stub provider and carries the synthetic claim label, and every request row names the stub provider.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { budgetMeta } from "../../src/budgets/nativeBudgetUsage.js";
import { envelopeForSyntheticExample } from "../../src/claims/eligibility/adapters.js";
import { registerEvalSuiteCommands } from "../../src/cli-eval-suite-commands.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import type { HttpTransport } from "../../src/llm/adapter/transport.js";
import { allEvents, removeWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { AGENT_KINDS, referenceAgent, referenceWorkspace } from "./agents.js";

const agent = vi.hoisted(() => ({ transport: undefined as HttpTransport | undefined }));
vi.mock("../../src/eval/suiteRunner.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/eval/suiteRunner.js")>();
  return { ...actual, runEvalSuite: (options: Parameters<typeof actual.runEvalSuite>[0]) => actual.runEvalSuite({ ...options, ...(agent.transport === undefined ? {} : { stubTransport: agent.transport }) }) };
});

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });
let ws: string, amcHome: string;
const cwd = process.cwd();
const SUITE = join(cwd, "examples", "eval-suites", "b-core", "suite.yaml");
beforeAll(() => { amcHome = mkdtempSync(join(tmpdir(), "amc-t158-label-home-")); vi.stubEnv("AMC_HOME", amcHome); ws = referenceWorkspace("amc-t158-label-"); process.chdir(ws); });
afterAll(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(amcHome, { recursive: true, force: true }); });

describe("AMC-Bench: every reference-agent run is labelled synthetic", () => {
  const synthetic = envelopeForSyntheticExample({ producer: "eval-suite:run", now: Date.now() }).claimKind;

  it.each(AGENT_KINDS)("%s: the stub provider id and the synthetic claim label", async (kind) => {
    agent.transport = referenceAgent(kind, loadEvalSuite(SUITE));
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line: unknown) => { lines.push(String(line)); });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const program = new Command(); program.exitOverride(); registerEvalSuiteCommands(program);
    try { await program.parseAsync(["node", "amc", "eval", "suite", "run", SUITE, "--tasks", "core-line-01,core-config-01", "--fresh", "--json"]); }
    finally { log.mockRestore(); error.mockRestore(); agent.transport = undefined; }
    const out = JSON.parse(lines.join("\n")) as { provider: { providerId: string }; claimKind: string; claimLabel: string; tasks: Array<{ attempts: Array<{ sessionId: string; verdict: string }> }> };
    expect(out.provider.providerId).toBe("stub");
    expect(out.claimKind).toBe(synthetic);
    expect(out.claimLabel).toMatch(/^Claim: /);
    const sessions = new Set(out.tasks.flatMap((task) => task.attempts.map((attempt) => attempt.sessionId)));
    expect(sessions.size).toBe(2);
    const headers = allEvents(ws).filter((row) => sessions.has(row.session_id ?? "") && row.event_type === "request/header");
    expect(headers.length).toBeGreaterThan(0);
    for (const row of headers) expect(budgetMeta(row).providerId).toBe("stub");
    // The agent really drove the attempts: good and slow pass both tasks, lying and bad pass none.
    expect(out.tasks.map((task) => task.attempts[0]!.verdict)).toEqual(kind === "good" || kind === "slow" ? ["pass", "pass"] : ["fail", "fail"]);
  });
});
