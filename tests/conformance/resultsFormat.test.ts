import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runHostProbes } from "../../packages/amc-conformance/lib/runner.mjs";
import { assertNotExample } from "../../src/claims/eligibility/exampleMode.js";
import { conformanceResultsV1Schema } from "../../src/contracts/index.js";
import { observeHostProtocol } from "./doubles/hostProtocolDouble.mjs";
import { DOUBLES, runConformance } from "./runConformance.js";

const correct = `${process.execPath} ${DOUBLES}/verifierDouble.mjs correct verify {artifact} {verifierArgs}`;

describe("conformance-results v1 (P1-32)", () => {
  test("a run's results parse as the contract and name the suite version and fixture digest", () => {
    const { raw } = runConformance("verifier", correct, ["--cases", "VER-00*", "--name", "amc-verify", "--impl-version", "0.1.0"]);
    const results = conformanceResultsV1Schema.parse(raw);
    expect(results).toMatchObject({ suiteVersion: "1.0.0", specVersion: "1.0", class: "verifier", implementation: { name: "amc-verify", version: "0.1.0" } });
    expect(results.fixtureSetDigest).toMatch(/^[0-9a-f]{64}$/);
  }, 120_000);

  test("conformant is false when a normative case is skipped, and the contract refuses a file that says otherwise", () => {
    const { raw, status } = runConformance("verifier", correct, ["--cases", "VER-001"]);
    const results = conformanceResultsV1Schema.parse(raw);
    expect(results.cases.filter(item => item.outcome === "skipped").length).toBeGreaterThan(0);
    expect(results.conformant).toBe(false);
    expect(status).toBe(1);
    expect(conformanceResultsV1Schema.safeParse({ ...results, conformant: true }).success).toBe(false);
  }, 120_000);

  test("the committed AMC verifier results are conformant under the current fixture set", () => {
    const committed = conformanceResultsV1Schema.parse(JSON.parse(readFileSync("spec/conformance/results/amc-verify-0.1.0.json", "utf8")));
    const { raw } = runConformance("verifier", correct, ["--cases", "VER-001"]);
    expect(committed).toMatchObject({ class: "verifier", conformant: true });
    // A fixture or manifest change makes the committed file stale; regenerate it with npm run conformance:verifier.
    expect(committed.fixtureSetDigest).toBe((raw as { fixtureSetDigest: string }).fixtureSetDigest);
  }, 120_000);

  test("an installed host is not-run by default and cannot inherit the payload conformance claim", () => {
    const { status, raw } = runConformance("adapter", "", ["--probe-host", "claude-code", "--host-version", "2.1.325"]);
    const results = conformanceResultsV1Schema.parse(raw);
    expect(results).toMatchObject({
      conformant: false,
      probeSubject: { host: "claude-code", hostVersion: "2.1.325", double: null },
      claimKind: "self_reported",
      summary: { normativePassed: 0, normativeTotal: 0, probeOutcomes: { pass: 0, fail: 0, "not-observable": 0, "not-run": 11 } },
    });
    expect(results.cases).toHaveLength(11);
    expect(results.cases.every(item => item.outcome === "not-run" && item.diff?.reason)).toBe(true);
    expect(status).toBe(1);
    expect(conformanceResultsV1Schema.safeParse({ ...results, conformant: true }).success).toBe(false);
  });
});

const protocolDouble = { host: "amc-native", hostVersion: "fixture-1", double: "host-protocol-double" };

describe("host probe result contract", () => {
  test("records each scenario separately and names the synthetic subject and fixture set", async () => {
    const raw = await runHostProbes(protocolDouble, observeHostProtocol);
    const results = conformanceResultsV1Schema.parse(raw);
    expect(results.probeSubject).toEqual(protocolDouble);
    expect(results.claimKind).toBe("synthetic_example");
    expect(() => assertNotExample(results, "signed")).toThrow("synthetic_example results cannot be signed");
    expect(results.fixtureSetDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(results.summary.probeOutcomes).toEqual({ pass: 11, fail: 0, "not-observable": 0, "not-run": 0 });
    expect(results.cases.map(row => row.hostVersion)).toEqual(Array(11).fill("fixture-1"));
    expect(results.conformant).toBe(false);
  });

  test("keeps unobservable cases separate from executed and filtered cases", async () => {
    const seen: string[] = [];
    const raw = await runHostProbes({ ...protocolDouble, host: "pi", cases: "*stream*" }, id => {
      seen.push(id);
      return observeHostProtocol(id);
    });
    const results = conformanceResultsV1Schema.parse(raw);
    expect(seen).toEqual([]);
    expect(results.summary.probeOutcomes).toEqual({ pass: 0, fail: 0, "not-observable": 1, "not-run": 10 });
    expect(results.cases.find(row => row.id === "stream")).toMatchObject({ outcome: "not-observable", diff: { reason: "not governed: stream" } });
  });

  test("rejects relabelled evidence, missing reasons and incorrect counts", async () => {
    const result = conformanceResultsV1Schema.parse(await runHostProbes({ ...protocolDouble, cases: "turn" }, observeHostProtocol));
    const [first, second, ...rest] = result.cases;
    const malformed = [
      { ...result, probeSubject: undefined },
      { ...result, claimKind: "self_reported" },
      { ...result, implementation: { ...result.implementation, version: "wrong" } },
      { ...result, cases: [{ ...first, hostVersion: "wrong" }, second, ...rest] },
      { ...result, cases: [{ ...first, diff: { reason: "not a pass" } }, second, ...rest] },
      { ...result, cases: [first, { ...second, diff: null }, ...rest] },
      { ...result, cases: [first, { ...second, outcome: "skipped" }, ...rest] },
      { ...result, cases: [] },
      { ...result, summary: { ...result.summary, probeOutcomes: { ...result.summary.probeOutcomes, pass: 11 } } },
    ];
    expect(malformed.map(raw => conformanceResultsV1Schema.safeParse(raw).success)).toEqual(Array(malformed.length).fill(false));
  });

  test("accepts an alternate route when the driver observes a signed decision before dispatch", async () => {
    const results = await runHostProbes({ ...protocolDouble, cases: "model-override" }, id => observeHostProtocol(id, "record-override"));
    expect(results.cases.find(row => row.id === "model-override")).toMatchObject({ outcome: "pass", diff: null });
  });

  test("accepts a command driver and keeps a missing fixture distinct from a pass", () => {
    const invoke = "import('./tests/conformance/doubles/hostProtocolDouble.mjs').then(m=>console.log(JSON.stringify(m.observeHostProtocol(process.argv[1]))))";
    const options = ["--probe-host", "amc-native", "--host-version", "fixture-1", "--probe-double", "host-protocol-double", "--cases", "turn"];
    const pass = runConformance("adapter", `${process.execPath} -e ${invoke} {probe}`, options);
    expect(pass.status).toBe(0);
    expect(conformanceResultsV1Schema.parse(pass.raw).summary.probeOutcomes).toEqual({ pass: 1, fail: 0, "not-observable": 0, "not-run": 10 });
    const missing = runConformance("adapter", `${process.execPath} -e console.log(JSON.stringify({notRun:"missing-binary"})) {probe}`, options);
    expect(missing.status).toBe(1);
    expect(conformanceResultsV1Schema.parse(missing.raw).cases[0]).toMatchObject({ outcome: "not-run", diff: { reason: "missing-binary" } });
  });

  test("rejects policy evidence without independently expected reasons", async () => {
    const result = await runHostProbes({ ...protocolDouble, cases: "policy-floor" }, () => ({ input: {}, events: [
      { kind: "user-denial", reason: "unrelated message" },
      { kind: "signed-denial", reason: "different policy", signed: true },
    ] }));
    expect(result.cases.find(row => row.id === "policy-floor")).toMatchObject({ outcome: "fail" });
  });

  test("refuses unknown host fixture IDs before starting the driver", async () => {
    const root = mkdtempSync(join(tmpdir(), "amc-host-probe-manifest-"));
    try {
      const dir = join(root, "spec", "conformance", "v1");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "host-probes.json"), JSON.stringify({ cases: [{ id: "bad\u001b[0m", unobservable: [] }] }));
      await expect(runHostProbes({ root, ...protocolDouble }, observeHostProtocol)).rejects.toThrow("invalid host probe manifest");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("broken host protocol doubles", () => {
  test.each([
    ["drop-start", "turn"], ["drop-end", "turn"], ["reorder-turn", "turn"], ["wrong-principal", "turn"], ["unsigned-turn", "turn"],
    ["late-guard", "tool-allow"], ["wrong-tool", "tool-allow"], ["rewrite-args", "tool-allow"],
    ["run-on-deny", "tool-deny"], ["drop-denial-text", "tool-deny"], ["run-on-timeout", "tool-timeout"],
    ["early-stream", "stream"], ["drop-stream-record", "stream"], ["unsigned-stream", "stream"],
    ["keep-working", "interrupt-tool"], ["complete-after-cancel", "interrupt-tool"],
    ["keep-working", "interrupt-model"], ["complete-after-cancel", "interrupt-model"],
    ["silent-override", "model-override"], ["late-route-record", "model-override"], ["ignore-route-deny", "model-override"],
    ["run-on-deny", "policy-guard"], ["drop-denial-text", "policy-guard"], ["drop-denial-record", "policy-guard"],
    ["run-on-deny", "policy-floor"], ["drop-denial-text", "policy-floor"], ["drop-denial-record", "policy-floor"],
    ["run-on-deny", "policy-approval"], ["drop-denial-text", "policy-approval"], ["unsigned-denial", "policy-approval"],
  ])("%s fails %s", async (fault, scenario) => {
    const results = await runHostProbes({ ...protocolDouble, cases: scenario }, id => observeHostProtocol(id, fault));
    expect(results.cases.find(row => row.id === scenario)).toMatchObject({ outcome: "fail", diff: { reason: expect.any(String) } });
    expect(results.summary.probeOutcomes).toEqual({ pass: 0, fail: 1, "not-observable": 0, "not-run": 10 });
  });
});
