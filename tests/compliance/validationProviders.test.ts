/**
 * HP-41 provider records: which models served completed requests (from signed rows joined to their headers), the
 * signed processor and residency registers, and every way a record falls short, named as a gap.
 */
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { captureValidationEvidenceKeys, type ValidationEvidenceAuthority } from "../../src/compliance/validationEvidenceKeys.js";
import { buildProviderSection, providerObservations, servedRequests, type ProviderSection, type ServedRequest } from "../../src/compliance/validationProviders.js";
import { processorRegistryPath, signProcessorRegistry } from "../../src/dataflow/processorRegistry.js";
import { destinationRegistryPath, signDestinationRegistry } from "../../src/residency/destinationRegistry.js";
import { workspaceSelfTrust } from "../../src/trust/trustContext.js";
import type { EvidenceEvent } from "../../src/types.js";
import { initWorkspace } from "../../src/workspace.js";
import { loopHarness, ok, StubToolSeam, textStep, toolStepMulti } from "../helpers/agentLoopHarness.js";

const NOW = Date.UTC(2026, 10, 25);
const ORIGIN = "https://api.anthropic.invalid";
let rows: EvidenceEvent[], recordingDir: string;

beforeAll(async () => {
  const run = loopHarness({ tools: new StubToolSeam({ look: async () => ok("tool output secret-payload-text") }),
    scripts: [toolStepMulti([{ name: "look", id: "call-1", args: JSON.stringify({ q: "secret-argument-text" }) }]), textStep("done")] });
  recordingDir = run.dir;
  run.driver.followup("secret-user-prompt-text");
  await run.driver.whenIdle();
  run.finish();
  rows = run.events();
}, 120_000);
afterAll(() => { rmSync(recordingDir, { recursive: true, force: true }); });

const byType = (type: string) => rows.filter(row => row.event_type === type);
const withMeta = (row: EvidenceEvent, change: (meta: Record<string, unknown>) => Record<string, unknown>): EvidenceEvent =>
  ({ ...row, meta_json: JSON.stringify(change(JSON.parse(row.meta_json) as Record<string, unknown>)) });

describe("served requests", () => {
  it("counts only completed responses joined to a signed header of the same session, including a header before the window", () => {
    const all = servedRequests(rows, rows);
    expect(all.unattributed).toBe(0);
    expect(all.served.map(request => [request.providerId, request.model, request.baseUrl])).toEqual([["anthropic", "claude-loop-test", ORIGIN], ["anthropic", "claude-loop-test", ORIGIN]]);
    expect(all.served[0]!.header).toEqual({ sessionId: byType("request/header")[0]!.session_id, rowId: byType("request/header")[0]!.id, eventHash: byType("request/header")[0]!.event_hash });
    // The window holds only the responses; their headers are earlier rows of the same verified session.
    expect(servedRequests(byType("request/response"), rows).served).toHaveLength(2);
    const failed = byType("request/response").map(row => withMeta(row, meta => ({ ...meta, outcome: "failed" })));
    expect(servedRequests(failed, rows)).toEqual({ served: [], unattributed: 0 });
  });

  it("counts a response it cannot tie to a header as unattributed, never as served", () => {
    const [first] = byType("request/response");
    const cases = [
      withMeta(first!, meta => ({ ...meta, headerEventId: "no-such-header" })),
      withMeta(first!, meta => ({ ...meta, providerId: "openai" })),
      { ...first!, session_id: "another-session" }
    ];
    for (const response of cases) expect(servedRequests([response], rows)).toEqual({ served: [], unattributed: 1 });
    expect(servedRequests([first!], rows.filter(row => row.event_type !== "request/header"))).toEqual({ served: [], unattributed: 1 });
  });
});

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});

function workspace(): { ws: string; authority: ValidationEvidenceAuthority } {
  const root = mkdtempSync(join(tmpdir(), "amc-provider-records-"));
  roots.push(root);
  const ws = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "amc-home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "validation-fixture-only");
  initWorkspace({ workspacePath: ws, trustBoundaryMode: "isolated" });
  return { ws, authority: captureValidationEvidenceKeys(ws, workspaceSelfTrust(ws)) };
}

const contract = (effective: string, expires: string | null) => ({ kind: "DPA", reference: "DPA-7", effective, expires, dataClasses: ["pii"] });
function processors(ws: string, opts: { baseUrl?: string; contracts?: object[] } = {}): void {
  mkdirSync(join(ws, ".amc", "dataflow"), { recursive: true });
  writeFileSync(processorRegistryPath(ws), YAML.stringify({ schemaVersion: "amc.dataflow-processors/v1", experimental: true,
    processors: [{ processorId: "anthropic-pbc", legalName: "Example Processor Inc.", contracts: opts.contracts ?? [contract("2026-01-01", null)] }],
    purposes: [{ purposeId: "support", allowedDataClasses: ["pii"], allowedTools: ["look"], allowedProcessors: ["anthropic-pbc"] }],
    bindings: [{ providerId: "anthropic", baseUrl: opts.baseUrl ?? ORIGIN, processorId: "anthropic-pbc", purposeId: "support" }] }));
  signProcessorRegistry(ws);
}
const destination = (id: string, hosts: string[]) => ({ destinationId: id, match: { hosts }, channels: ["provider"],
  region: { jurisdiction: "EU", code: "eu-west-1" }, transferBasis: null });
function residency(ws: string, destinations: object[]): void {
  mkdirSync(join(ws, ".amc", "residency"), { recursive: true });
  writeFileSync(destinationRegistryPath(ws), YAML.stringify({ schemaVersion: "amc.residency-destinations/v1", profile: null, destinations, rules: [] }));
  signDestinationRegistry(ws);
}

const served = (): ServedRequest[] => servedRequests(rows, rows).served;
const section = (ws: string, authority: ValidationEvidenceAuthority, requests = served(), extra: { servedUnattributed?: number; sessionChains?: number } = {}) =>
  buildProviderSection(ws, authority, { verified: [], served: requests, servedUnattributed: extra.servedUnattributed ?? 0,
    unverifiable: Array.from({ length: extra.sessionChains ?? 0 }, (_, i) => ({ kind: "session-chain", id: `s${i}`, reason: "did not verify" })) }, NOW);
const gapsOf = (built: ProviderSection) => built.records.flatMap(record => record.gaps);

describe("provider section", () => {
  it("records a served route with its signed processor and single residency declaration, and supports the control", () => {
    const { ws, authority } = workspace();
    processors(ws);
    residency(ws, [destination("anthropic-eu", ["api.anthropic.invalid"])]);
    const built = section(ws, authority);
    expect(built.registers).toMatchObject({ processors: { state: "verified", source: "declared by the workspace" }, residency: { state: "verified" } });
    expect(built.records).toEqual([expect.objectContaining({ providerId: "anthropic", gaps: [],
      observed: { source: "observed in signed session evidence", routes: [expect.objectContaining({ model: "claude-loop-test", endpointOrigin: ORIGIN, completedRequests: 2 })] } })]);
    expect(built.records[0]!.declared).toMatchObject({ processors: [{ processorId: "anthropic-pbc", reviewDate: "not held in the signed register" }],
      residency: [{ destinationId: "anthropic-eu", jurisdiction: "EU", region: "eu-west-1" }] });
    expect(providerObservations(built)).toMatchObject({ unverifiable: [], verified: [{ reference: { kind: "provider-record", outcome: "support", facts: { providers: 1, completedRequests: 2 } } }] });
    const text = JSON.stringify(built);
    for (const secret of ["secret-user-prompt-text", "secret-argument-text", "secret-payload-text", "AMC_LOOP_TEST_KEY", "max_tokens", "x-api-key"]) expect(text).not.toContain(secret);
  });

  it("names a gap for missing registers, a missing binding, no contract in effect, and missing or ambiguous residency", () => {
    const { ws, authority } = workspace();
    expect(gapsOf(section(ws, authority))).toEqual([
      `No verified signed processor register (.amc/dataflow/processors.yaml) holds a record for ${ORIGIN}.`,
      `No verified signed residency register (.amc/residency/destinations.yaml) declares a region for ${ORIGIN}.`]);
    processors(ws, { baseUrl: "https://other.example" });
    residency(ws, []);
    expect(gapsOf(section(ws, authority))).toEqual([`No signed processor record binds this provider at ${ORIGIN}.`, `No single signed residency declaration with a region matches ${ORIGIN}.`]);
    processors(ws, { contracts: [contract("2025-01-01", "2025-12-31")] });
    residency(ws, [destination("eu", ["api.anthropic.invalid"]), destination("wild", ["*.anthropic.invalid"])]);
    const built = section(ws, authority);
    expect(gapsOf(built)).toEqual(["Processor anthropic-pbc has no data-handling contract in effect on 2026-11-25.", `No single signed residency declaration with a region matches ${ORIGIN}.`]);
    expect(providerObservations(built).verified).toEqual([]);
    expect(providerObservations(built).unverifiable).toEqual([expect.objectContaining({ kind: "provider-record", id: "anthropic" })]);
  });

  it("takes the declaration for the exact port, and at a shared server the one that names the provider", () => {
    const { ws, authority } = workspace();
    processors(ws, { baseUrl: ORIGIN + "/claude" });
    const requests = served().map(request => ({ ...request, baseUrl: ORIGIN + "/claude" }));
    const row = (id: string, port: number, path: string, jurisdiction: string) => ({ ...destination(id, ["api.anthropic.invalid"]),
      match: { hosts: ["api.anthropic.invalid"], pathPrefixes: [path], port }, region: { jurisdiction, code: "declared-by-owner" } });
    residency(ws, [row("a4-ai-openai", 443, "/", "US"), row("a4-ai-anthropic", 443, "/claude", "DE")]);
    const built = section(ws, authority, requests);
    expect(gapsOf(built)).toEqual([]);
    expect(built.records[0]!.declared.residency).toEqual([expect.objectContaining({ destinationId: "a4-ai-anthropic", jurisdiction: "DE" })]);
    residency(ws, [row("a4-ai-anthropic", 8443, "/claude", "DE")]);
    expect(gapsOf(section(ws, authority, requests))).toEqual([`No single signed residency declaration with a region matches ${ORIGIN}.`]);
  });

  it("treats registers signed by a key other than the captured configuration key as unverified", () => {
    const { ws, authority } = workspace();
    processors(ws);
    residency(ws, [destination("anthropic-eu", ["api.anthropic.invalid"])]);
    const other = generateKeyPairSync("ed25519").publicKey.export({ format: "pem", type: "spki" }).toString();
    const foreign = { ...authority, publicKey: () => other } as ValidationEvidenceAuthority;
    const built = section(ws, foreign);
    expect(built.registers).toMatchObject({ processors: { state: "invalid", digestSha256: null }, residency: { state: "invalid" } });
    expect(gapsOf(built)[0]).toContain("No verified signed processor register");
  });

  it("names a header with no endpoint, unattributed responses and unverified sessions, each withholding support", () => {
    const { ws, authority } = workspace();
    processors(ws);
    residency(ws, [destination("anthropic-eu", ["api.anthropic.invalid"])]);
    const noEndpoint = section(ws, authority, served().map(request => ({ ...request, baseUrl: null })));
    expect(gapsOf(noEndpoint)).toEqual(["The signed request rows do not record the endpoint, so no processor or residency record can be matched."]);
    const unattributed = providerObservations(section(ws, authority, served(), { servedUnattributed: 3 }));
    expect(unattributed).toMatchObject({ verified: [], unverifiable: [{ id: "unattributed-responses", reason: "3 completed responses could not be tied to a signed request header." }] });
    const unverified = providerObservations(section(ws, authority, served(), { sessionChains: 2 }));
    expect(unverified).toMatchObject({ verified: [], unverifiable: [{ id: "unverified-sessions" }] });
    expect(providerObservations(section(ws, authority, []))).toEqual({ verified: [], unverifiable: [] });
    expect(providerObservations(undefined)).toEqual({ verified: [], unverifiable: [] });
  });
});
