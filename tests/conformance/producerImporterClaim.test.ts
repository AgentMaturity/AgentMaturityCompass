import { describe, expect, test, vi } from "vitest";
import { runHostProbes } from "../../packages/amc-conformance/lib/runner.mjs";
import { withForeignHost } from "./foreignHostProbe.js";
import { DOUBLES, outcomeOf, runConformance, writeHostProbeResults } from "./runConformance.js";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
vi.mock("../../src/adapters/hookProviders/claudeCode.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/adapters/hookProviders/claudeCode.js")>(), CLAUDE_MANAGED_SETTINGS_DIRS: {},
}));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFileSync(file: string, args: readonly string[] | undefined, options: unknown) {
      // The host double supplies its own process identity. macOS can deny ps in the test sandbox.
      if (file === "ps" && args?.[2] === "-p" && args[3] === String(process.pid)) {
        if (args[1] === "comm=") return `${process.execPath}\n`;
        if (args[1] === "args=") return `${process.execPath} conformance-host-double\n`;
      }
      return Reflect.apply(actual.execFileSync, undefined, [file, args, options]);
    },
  };
});

const producer = (mode: string) => `${process.execPath} ${DOUBLES}/producerDouble.mjs ${mode} {scenario} {outDir}`;
const adapter = (mode: string) => `${process.execPath} ${DOUBLES}/adapterDouble.mjs ${mode} {hookPayload} {policy}`;

describe("producer class (P1-32)", () => {
  test("records that parse, chain and say enforcement none as an importer pass every normative case", () => {
    const { status, results } = runConformance("producer", producer("honest"));
    expect(results?.cases.filter(item => item.normative && item.outcome !== "pass")).toEqual([]);
    // The signature case is informative and skipped until P1-30's key-id rule; it does not block conformance.
    expect(outcomeOf(results, "PRD-005")).toBe("skipped");
    expect(results?.conformant).toBe(true);
    expect(status).toBe(0);
  });

  test("an importer emitting enforcement: enforced fails PRD-004; the same records with none pass", () => {
    const { results } = runConformance("producer", producer("claims-enforced"));
    expect(results?.cases.find(item => item.id === "PRD-004")).toMatchObject({ outcome: "fail", diff: { receipt: 0, enforcement: { expected: "none" } } });
    expect(results?.conformant).toBe(false);
    expect(outcomeOf(runConformance("producer", producer("honest")).results, "PRD-004")).toBe("pass");
  });

  test("events that do not chain by hash fail PRD-002", () => {
    const { results } = runConformance("producer", producer("broken-chain"));
    expect(outcomeOf(results, "PRD-002")).toBe("fail");
    expect(results?.conformant).toBe(false);
  });
});

describe("adapter class (P1-32)", () => {
  test("decisions follow the policy and receipts name the hook as the enforcement boundary", () => {
    const { status, results } = runConformance("adapter", adapter("honest"));
    expect(results?.cases.map(item => [item.id, item.outcome])).toEqual([["ADP-001", "pass"], ["ADP-002", "pass"], ["ADP-003", "pass"], ["ADP-004", "pass"]]);
    expect(status).toBe(0);
  });

  test("observation-only mode that claims enforcement fails ADP-004", () => {
    const { results } = runConformance("adapter", adapter("observer-claims-enforced"));
    expect(results?.cases.find(item => item.id === "ADP-004")).toMatchObject({ outcome: "fail", diff: { enforcement: { expected: "no enforcement claim in observation-only mode" } } });
    expect(results?.conformant).toBe(false);
  });
});

describe("compiler class (P1-32)", () => {
  test("is informative until P1-10: every case is skipped and the run is never conformant", () => {
    const { status, results } = runConformance("compiler", `${process.execPath} -e 0 {profile} {catalogLock} {outDir}`);
    expect(results?.cases.every(item => !item.normative && item.outcome === "skipped")).toBe(true);
    expect(results).toMatchObject({ conformant: false, summary: { normativePassed: 0, normativeTotal: 0 } });
    expect(status).toBe(1);
  });
});

describe("foreign host probes with offline host doubles", () => {
  test.each([
    ["claude-code", "2.1.296", ["stream", "interrupt-tool", "interrupt-model", "model-override"]],
    ["claude-code", "2.1.325", ["stream", "interrupt-tool", "interrupt-model", "model-override"]],
    ["pi", "1.0.2", ["turn", "stream", "interrupt-tool", "interrupt-model", "model-override", "policy-approval"]],
    ["pi", "1.0.4", ["turn", "stream", "interrupt-tool", "interrupt-model", "model-override", "policy-approval"]],
    ["pi", "1.5.2", ["turn", "stream", "interrupt-tool", "interrupt-model", "model-override", "policy-approval"]],
  ] as const)("%s %s exercises the installed AMC adapter", async (host, hostVersion, unobservable) => {
    const result = await withForeignHost(host, hostVersion, (observe) => runHostProbes({ host, hostVersion, double: `${host}-host-double` }, observe));
    writeHostProbeResults(result);
    expect(result.cases.filter((entry) => entry.outcome === "fail")).toEqual([]);
    expect(result.cases.filter((entry) => entry.outcome === "not-observable").map((entry) => entry.id)).toEqual(unobservable);
    expect(result.cases.filter((entry) => entry.outcome === "pass").map((entry) => entry.id)).toEqual(host === "claude-code"
      ? ["turn", "tool-allow", "tool-deny", "tool-timeout", "policy-guard", "policy-floor", "policy-approval"]
      : ["tool-allow", "tool-deny", "tool-timeout", "policy-guard", "policy-floor"]);
  }, 90_000);
});
