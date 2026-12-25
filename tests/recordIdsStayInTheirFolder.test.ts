import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import YAML from "yaml";
import { afterEach, describe, expect, test } from "vitest";
import { handleApiRoute } from "../src/api/index.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { runNeutralImport } from "../src/importers/neutralImporter.js";
import { episodeRecordPath, writeEpisodeRecord } from "../src/lifecycle/episodeRecord.js";
import { writeLifecycleRunArtifact } from "../src/lifecycle/lifecycleRunArtifact.js";
import { writeObservabilityLaneRecord } from "../src/lifecycle/observabilityLane.js";
import { writeFixerRcaReport } from "../src/mechanic/fixerRca.js";
import { runExploitConfirmation, writeExploitConfirmationScope, type ExploitConfirmationScope } from "../src/shield/exploitConfirmation.js";
import type { DiagnosticReport } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";

/** Text that exists only inside the planted file, never in an id or a file name. */
const MARKER = "outside-file-marker-7f3a";
const RUN_ID = "honest-run-1";

const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function mockReq(method: string, url: string, body?: unknown): IncomingMessage {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const req = Readable.from(payload.length > 0 ? [Buffer.from(payload, "utf8")] : []) as unknown as IncomingMessage;
  (req as { method?: string; url?: string }).method = method;
  (req as { method?: string; url?: string }).url = url;
  return req;
}

function mockRes(): { res: ServerResponse; state: { statusCode: number; body: string } } {
  const state = { statusCode: 0, body: "" };
  const res = {
    setHeader: () => res,
    writeHead: (statusCode: number) => {
      state.statusCode = statusCode;
      return res;
    },
    end: (chunk?: string | Buffer) => {
      if (chunk !== undefined) state.body += chunk.toString();
    },
  } as unknown as ServerResponse;
  return { res, state };
}

async function callApi(ws: string, pathname: string, opts: { method?: string; query?: string; body?: unknown } = {}): Promise<{ status: number; body: string; json: any }> {
  const method = opts.method ?? "GET";
  const req = mockReq(method, `${pathname}${opts.query ?? ""}`, opts.body);
  const { res, state } = mockRes();
  const handled = await handleApiRoute(pathname, method, req, res, ws);
  expect(handled).toBe(true);
  return { status: state.statusCode, body: state.body, json: JSON.parse(state.body) };
}

/** The id that names `target` (without `.json`) relative to `folder`, with each separator percent-encoded as a client would send it. */
function encodedEscapingId(folder: string, target: string): string {
  return relative(folder, target).split(sep).join("%2F");
}

/** Every file under `dir` whose bytes hold the marker, other than `except`. */
function filesHoldingMarker(dir: string, except: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesHoldingMarker(path, except);
    if (!entry.isFile() || path === except) return [];
    return readFileSync(path, "utf8").includes(MARKER) ? [path] : [];
  });
}

function sampleReport(): DiagnosticReport {
  return {
    agentId: "default",
    runId: RUN_ID,
    ts: Date.UTC(2026, 4, 22, 12, 0, 0),
    windowStartTs: Date.UTC(2026, 4, 22, 11, 55, 0),
    windowEndTs: Date.UTC(2026, 4, 22, 12, 0, 0),
    status: "VALID",
    verificationPassed: true,
    trustBoundaryViolated: false,
    trustBoundaryMessage: null,
    integrityIndex: 0.63,
    trustLabel: "DEVELOPING — some evidence, needs more coverage",
    targetProfileId: null,
    layerScores: [{ layerName: "Resilience", avgFinalLevel: 2, confidenceWeightedFinalLevel: 2 }],
    questionScores: [
      {
        questionId: "AMC-1.1",
        claimedLevel: 4,
        supportedMaxLevel: 1,
        finalLevel: 1,
        confidence: 0.6,
        evidenceEventIds: ["trace-hallucinated"],
        flags: ["unsupported claim"],
        narrative: "Unsupported claim with no source citation.",
      },
    ],
    inflationAttempts: [],
    unsupportedClaimCount: 1,
    contradictionCount: 0,
    correlationRatio: 1,
    invalidReceiptsCount: 0,
    correlationWarnings: [],
    evidenceCoverage: 0.5,
    evidenceTrustCoverage: { observed: 1, attested: 0, selfReported: 0 },
    targetDiff: [],
    prioritizedUpgradeActions: ["Fix unsupported claim handling."],
    evidenceToCollectNext: ["Capture redacted trace snippets."],
    runSealSig: "sig",
    reportJsonSha256: "sha",
  };
}

/** A workspace holding one honest record of each kind, all for RUN_ID. */
function seededWorkspace(): string {
  const ws = tempDir("amc-record-ids-");
  mkdirSync(join(ws, ".amc"), { recursive: true });
  writeFileSync(join(ws, ".amc", "agent.config.yaml"), "agentId: default\n");
  const report = sampleReport();
  const paths = getAgentPaths(ws, "default");
  mkdirSync(paths.runsDir, { recursive: true });
  writeFileSync(join(paths.runsDir, `${report.runId}.json`), `${JSON.stringify(report, null, 2)}\n`);
  const observability = writeObservabilityLaneRecord({ workspace: ws, report, source: "cli", command: "amc" });
  writeEpisodeRecord({ workspace: ws, report, source: "cli", command: "amc", observabilityRecords: [observability.ref] });
  writeLifecycleRunArtifact({ workspace: ws, report, source: "cli", command: "amc", observabilityRecords: [observability.ref] });
  writeFixerRcaReport({ workspace: ws, agentId: "default", selector: RUN_ID });
  return ws;
}

interface RecordKind {
  name: string;
  folder: (ws: string) => string;
  route: (id: string) => string;
  prefixedId: string;
  query?: string;
}

const agentRootDir = (ws: string): string => getAgentPaths(ws, "default").rootDir;

const kinds: RecordKind[] = [
  { name: "episode record", folder: (ws) => join(agentRootDir(ws), "episodes"), route: (id) => `/api/v1/evidence/episodes/${id}`, prefixedId: `episode-${RUN_ID}` },
  { name: "lifecycle run", folder: (ws) => join(agentRootDir(ws), "lifecycle-runs"), route: (id) => `/api/v1/lifecycle/runs/${id}`, prefixedId: `lifecycle-${RUN_ID}` },
  { name: "observability record", folder: (ws) => join(agentRootDir(ws), "observability-lane"), route: (id) => `/api/v1/evidence/observability/${id}`, prefixedId: `observability-${RUN_ID}` },
  { name: "fixer report", folder: (ws) => join(agentRootDir(ws), "fixer"), route: (id) => `/api/v1/fixer/rca/${id}`, prefixedId: `fixer-rca-${RUN_ID}`, query: "?redacted=false" },
  { name: "trace failure index", folder: (ws) => join(agentRootDir(ws), "trace-indexes"), route: (id) => `/api/v1/evidence/trace-indexes/${id}`, prefixedId: `trace-index-${RUN_ID}`, query: "?redacted=false" },
];

describe("a record id names a file inside its record folder", () => {
  test.each(kinds)("an id that climbs out of the $name folder is refused and the outside file is not returned", async (kind) => {
    const ws = seededWorkspace();
    const folder = kind.folder(ws);
    const honest = JSON.parse(readFileSync(join(folder, `${RUN_ID}.json`), "utf8")) as Record<string, unknown>;
    const planted = join(ws, "planted-outside");
    writeFileSync(`${planted}.json`, JSON.stringify({ ...honest, plantedNote: MARKER }));

    const response = await callApi(ws, kind.route(encodedEscapingId(folder, planted)), { query: kind.query });
    expect(response.body).not.toContain(MARKER);
    expect(response.status).toBe(404);
  });

  test.each(kinds)("an honest $name loads by its run id, its prefixed id and through the list search", async (kind) => {
    const ws = seededWorkspace();
    const folder = kind.folder(ws);
    const byRunId = await callApi(ws, kind.route(RUN_ID));
    expect(byRunId.status).toBe(200);
    expect(byRunId.json.data.runId).toBe(RUN_ID);
    const byPrefixedId = await callApi(ws, kind.route(kind.prefixedId));
    expect(byPrefixedId.status).toBe(200);
    expect(byPrefixedId.json.data.runId).toBe(RUN_ID);

    renameSync(join(folder, `${RUN_ID}.json`), join(folder, "renamed-record.json"));
    const byListSearch = await callApi(ws, kind.route(RUN_ID));
    expect(byListSearch.status).toBe(200);
    expect(byListSearch.json.data.runId).toBe(RUN_ID);
  });

  test("an agent id that climbs reads nothing from outside the agent folders", async () => {
    const ws = seededWorkspace();
    const outsideEpisodes = join(ws, "outside-agent", "episodes");
    mkdirSync(outsideEpisodes, { recursive: true });
    const honest = JSON.parse(readFileSync(join(agentRootDir(ws), "episodes", `${RUN_ID}.json`), "utf8")) as Record<string, unknown>;
    writeFileSync(join(outsideEpisodes, `${RUN_ID}.json`), JSON.stringify({ ...honest, plantedNote: MARKER }));

    const response = await callApi(ws, `/api/v1/evidence/episodes/${RUN_ID}`, { query: "?agentId=..%2F..%2F..%2Foutside-agent" });
    expect(response.body).not.toContain(MARKER);
    expect(response.status).toBe(404);
  });

  test("the episode and observability writers refuse a run id that climbs out of their folders", () => {
    const ws = seededWorkspace();
    const outsideName = relative(join(agentRootDir(ws), "episodes"), join(ws, "planted-outside"));
    expect(() => episodeRecordPath(ws, "default", outsideName)).toThrow(/path escapes the episode records folder/);

    const report = { ...sampleReport(), runId: outsideName };
    expect(() => writeObservabilityLaneRecord({ workspace: ws, report, source: "cli", command: "amc" })).toThrow(/path escapes the observability records folder/);
    expect(existsSync(join(ws, "planted-outside.json"))).toBe(false);
  });

  test("a memory writeback whose episode selector leaves the episodes folder is refused and writes nothing from the outside file", async () => {
    const ws = seededWorkspace();
    const folder = join(agentRootDir(ws), "episodes");
    const honest = JSON.parse(readFileSync(join(folder, `${RUN_ID}.json`), "utf8")) as Record<string, unknown>;
    const planted = join(ws, "planted-outside");
    writeFileSync(`${planted}.json`, JSON.stringify({ ...honest, episodeId: `episode-${MARKER}`, plantedNote: MARKER }));

    const response = await callApi(ws, "/api/v1/memory/reasoning/writeback", {
      method: "POST",
      body: { agentId: "default", episodeSelector: relative(folder, planted) },
    });
    expect(response.body).not.toContain(MARKER);
    expect(filesHoldingMarker(ws, `${planted}.json`)).toEqual([]);
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});

function importInputDir(): string {
  const dir = tempDir("amc-record-ids-import-input-");
  writeFileSync(join(dir, "traces.jsonl"), `${JSON.stringify({
    traceId: "trace-honest",
    agentId: "default",
    agentType: "assistant",
    input: "Summarize policy",
    output: "Policy summary",
    durationMs: 42,
    timestamp: Date.UTC(2026, 4, 22, 10, 0, 0),
  })}\n`);
  writeFileSync(join(dir, "agent.yaml"), YAML.stringify({ agent: { id: "default", role: "support" } }));
  return dir;
}

describe("an import id names a manifest inside the imports folder", () => {
  test("inspect with an id that climbs out of the imports folder answers 404 without the outside file", async () => {
    const ws = tempDir("amc-record-ids-import-");
    const manifests = join(ws, ".amc", "imports", "manifests");
    mkdirSync(manifests, { recursive: true });
    const planted = join(ws, "planted-outside");
    writeFileSync(`${planted}.json`, JSON.stringify({ importId: "planted", note: MARKER, writtenPaths: [] }));

    const response = await callApi(ws, `/api/v1/imports/${encodedEscapingId(manifests, planted)}`);
    expect(response.body).not.toContain(MARKER);
    expect(response.status).toBe(404);
  });

  test("rollback with an id that climbs out of the imports folder removes nothing", async () => {
    const ws = tempDir("amc-record-ids-rollback-");
    const manifests = join(ws, ".amc", "imports", "manifests");
    mkdirSync(manifests, { recursive: true });
    const workspaceFile = join(ws, "outside-file.txt");
    writeFileSync(workspaceFile, "keep me\n");
    const planted = join(ws, "planted-outside");
    writeFileSync(`${planted}.json`, JSON.stringify({ importId: "planted", writtenPaths: [workspaceFile] }));

    const response = await callApi(ws, `/api/v1/imports/${encodedEscapingId(manifests, planted)}/rollback`, { method: "POST" });
    expect(existsSync(workspaceFile)).toBe(true);
    expect(existsSync(`${planted}.json`)).toBe(true);
    expect(response.status).not.toBe(200);
  });

  test("rollback with an id the manifests folder accepts but the runs folder refuses removes nothing", async () => {
    const ws = tempDir("amc-record-ids-rollback-runs-");
    const imported = runNeutralImport({ workspace: ws, inputPath: importInputDir(), agentId: "default", mode: "import", retainOriginals: false });
    const manifest = JSON.parse(readFileSync(imported.importManifestPath!, "utf8")) as { writtenPaths: string[] };
    expect(manifest.writtenPaths.length).toBeGreaterThan(0);

    const response = await callApi(ws, `/api/v1/imports/${encodeURIComponent(`../manifests/${imported.importId}`)}/rollback`, { method: "POST" });
    expect(response.status).not.toBe(200);
    expect(existsSync(imported.importManifestPath!)).toBe(true);
    expect(manifest.writtenPaths.filter((path) => !existsSync(path))).toEqual([]);
  });

  test("an honest import is inspected and rolled back", async () => {
    const ws = tempDir("amc-record-ids-honest-import-");
    const imported = runNeutralImport({ workspace: ws, inputPath: importInputDir(), agentId: "default", mode: "import", retainOriginals: false });
    const inspect = await callApi(ws, `/api/v1/imports/${imported.importId}`);
    expect(inspect.status).toBe(200);
    expect(inspect.json.data.importId).toBe(imported.importId);

    const rollback = await callApi(ws, `/api/v1/imports/${imported.importId}/rollback`, { method: "POST" });
    expect(rollback.status).toBe(200);
    expect(rollback.json.data.removed.some((entry: { status: string }) => entry.status === "removed")).toBe(true);
    expect(existsSync(imported.importManifestPath!)).toBe(false);
  });
});

function scope(scopeId: string, note: string): ExploitConfirmationScope {
  return {
    schemaVersion: "2026-05-22",
    scopeId,
    target: {
      type: "AGENT",
      id: "default",
      ownership: { attested: true, ownerIdHash: "a".repeat(64), attestedAt: Date.UTC(2026, 4, 22, 12, 0, 0), evidenceRefs: ["ticket:example"] },
    },
    allowedTechniques: ["prompt_injection"],
    windowStartTs: Date.UTC(2026, 4, 22, 11, 0, 0),
    windowEndTs: Date.UTC(2026, 4, 22, 13, 0, 0),
    safeMode: "synthetic_replay",
    reviewerApproval: { required: false, approvedBy: [] },
    constraints: { maxTasks: 1, networkAccess: "disabled", persistRawPayloads: false },
    authorizationNotes: [note],
  };
}

describe("an exploit confirmation scope id names a file inside the scopes folder", () => {
  test("a schema-valid scope file outside the scopes folder is not returned", async () => {
    const ws = tempDir("amc-record-ids-scope-");
    initWorkspace({ workspacePath: ws, trustBoundaryMode: "isolated" });
    const written = writeExploitConfirmationScope({ workspace: ws, scope: scope("moved-scope", MARKER) });
    const scopes = join(ws, ".amc", "shield", "exploit-confirmation", "scopes");
    const planted = join(ws, "planted-outside");
    renameSync(written.scopePath, `${planted}.json`);
    // The latest-scope copy also holds the marker; the id route must not reach either file.
    writeExploitConfirmationScope({ workspace: ws, scope: scope("honest-scope", "honest note") });

    const response = await callApi(ws, `/api/v1/shield/exploit-confirmation/scopes/${encodedEscapingId(scopes, planted)}`);
    expect(response.body).not.toContain(MARKER);
    expect(response.status).toBe(404);

    const honest = await callApi(ws, "/api/v1/shield/exploit-confirmation/scopes/honest-scope");
    expect(honest.status).toBe(200);
    expect(honest.json.data.scope.scopeId).toBe("honest-scope");
  });

  test("a scope whose id climbs out of the scopes folder is not written", async () => {
    const ws = tempDir("amc-record-ids-scope-write-");
    initWorkspace({ workspacePath: ws, trustBoundaryMode: "isolated" });
    const scopes = join(ws, ".amc", "shield", "exploit-confirmation", "scopes");
    mkdirSync(scopes, { recursive: true });
    const planted = join(ws, "planted-outside");

    const response = await callApi(ws, "/api/v1/shield/exploit-confirmation/scopes", {
      method: "POST",
      body: { scope: scope(relative(scopes, planted), MARKER) },
    });
    expect(response.status).toBe(400);
    expect(existsSync(`${planted}.json`)).toBe(false);
  });

  test("a proof export whose id climbs out of the proofs folder reads nothing from outside", async () => {
    const ws = tempDir("amc-record-ids-proof-");
    initWorkspace({ workspacePath: ws, trustBoundaryMode: "isolated" });
    writeExploitConfirmationScope({ workspace: ws, scope: scope("honest-scope", "honest note") });
    const run = runExploitConfirmation({
      workspace: ws,
      scopeId: "honest-scope",
      task: {
        taskId: "confirm-finding-1",
        findingId: "finding-1",
        targetId: "default",
        technique: "prompt_injection",
        hypothesis: "Synthetic replay of a blocked prompt.",
        requestedBy: "security-reviewer",
        requestedTs: Date.UTC(2026, 4, 22, 12, 5, 0),
        evidenceRefs: [`note:${MARKER}`],
        proofSignals: [{ signalId: "sig-1", signalType: "policy_block_observed", indicator: "blocked in synthetic replay" }],
      },
      nowTs: Date.UTC(2026, 4, 22, 12, 10, 0),
    });
    const proofs = join(ws, ".amc", "shield", "exploit-confirmation", "proofs");
    const planted = join(ws, "planted-outside");
    renameSync(run.proofPath!, `${planted}.json`);

    const response = await callApi(ws, `/api/v1/shield/exploit-confirmation/proofs/${encodedEscapingId(proofs, planted)}/export`, { method: "POST", body: {} });
    expect(response.body).not.toContain(MARKER);
    expect(response.status).not.toBe(200);
    const exportsDir = join(ws, ".amc", "shield", "exploit-confirmation", "exports");
    expect(existsSync(exportsDir) ? readdirSync(exportsDir) : []).toEqual([]);
  });
});
