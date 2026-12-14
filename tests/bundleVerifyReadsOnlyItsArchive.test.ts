/**
 * The evidence bundle verifier reads only files the archive holds. A signed manifest entry naming a path outside the
 * extracted folder is reported as missing from the archive and never opened, so the verify route and the bundle gate
 * answer the same whether such an outside file exists, matches the entry's claimed size and digest, or differs.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import { exportEvidenceBundle } from "../src/bundles/bundle.js";
import { writeSignedGatePolicy } from "../src/ci/gate.js";
import { getSigningKey, signHexDigest } from "../src/crypto/keys.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { openLedger } from "../src/ledger/ledger.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initWorkspace } from "../src/workspace.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

const roots: string[] = [];
const sha = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

function dir(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  roots.push(path);
  return path;
}

function tar(args: string[]): void {
  const result = spawnSync("tar", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`tar failed: ${result.stderr}`);
}

function extract(archive: string): string {
  const root = dir("amc-bundle-inside-x-");
  tar(["-xzf", archive, "-C", root]);
  return root;
}

function pack(root: string, name: string): string {
  const out = join(dir("amc-bundle-inside-out-"), name);
  tar(["-czf", out, "-C", root, "."]);
  return out;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  const address = server.address();
  await new Promise<void>((done) => server.close(() => done()));
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
}

let workspace: string;
let bundle: string;
let policyPath: string;
let scratchFile: string;
let outsideEntry: string;
let claimedBytes: Buffer;
let api: { url: string; close: () => Promise<void> };
let operatorCookie: string;
let viewerCookie: string;

/** A copy of `source` with its manifest changed and re-signed by the workspace's own auditor key. */
function resignedVariant(source: string, name: string, change: (root: string, files: Array<{ path: string; sha256: string; size: number }>) => void): string {
  const root = extract(source);
  const manifestPath = join(root, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { files: Array<{ path: string; sha256: string; size: number }> };
  change(root, manifest.files);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  const manifestSha256 = sha(readFileSync(manifestPath));
  const signature = signHexDigest(manifestSha256, getSigningKey(workspace, "artifact-seal"));
  writeFileSync(join(root, "manifest.sig"), JSON.stringify({ manifestSha256, signature, signedTs: Date.now(), signer: "auditor" }, null, 2));
  return pack(root, name);
}

beforeAll(async () => {
  vi.stubEnv("AMC_HOME", dir("amc-bundle-inside-home-"));
  workspace = dir("amc-bundle-inside-ws-");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  const ledger = openLedger(workspace);
  ledger.startSession({ sessionId: "s1", runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
  ledger.appendEvidence({ sessionId: "s1", runtime: "unknown", eventType: "stdout", payload: "observed", inline: true,
    meta: { questionId: "AMC-1.1", trustTier: "OBSERVED", agentId: "default" } });
  ledger.sealSession("s1");
  ledger.close();
  const run = await runDiagnostic({ workspace, window: "14d", targetName: "default", claimMode: "auto" });
  policyPath = join(workspace, "policy.json");
  writeSignedGatePolicy({ workspace, policyPath, policy: {
    minIntegrityIndex: 0, minOverall: 0,
    minLayer: { "Strategic Agent Operations": 0, "Leadership & Autonomy": 0, "Culture & Alignment": 0, Resilience: 0, Skills: 0 },
    requireObservedForLevel5: false, denyIfLowTrust: false
  } });
  bundle = join(workspace, "run.amcbundle");
  pinWorkspaceMonitor(workspace);
  exportEvidenceBundle({ workspace, runId: run.runId, outFile: bundle });

  // The verifier extracts into a fresh child of the system temp folder; the entry is written relative to such a child.
  scratchFile = join(dir("amc-bundle-inside-scratch-"), "scratch-outside.bin");
  outsideEntry = relative(join(tmpdir(), "made-up-child"), scratchFile).split(sep).join("/");
  claimedBytes = Buffer.from("scratch-outside claimed bytes\n");

  initUsersConfig({ workspace, username: "owner", password: "owner-pass-123" });
  addUser({ workspace, username: "operator", password: "operator-pass-123", roles: ["OPERATOR"] });
  addUser({ workspace, username: "viewer", password: "viewer-pass-123", roles: ["VIEWER"] });
  api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: await freePort(), token: "test-admin-token" });
  const login = async (username: string, password: string): Promise<string> => {
    const response = await fetch(`${api.url}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password }) });
    expect(response.status).toBe(200);
    return (response.headers.get("set-cookie") ?? "").split(";", 1)[0] ?? "";
  };
  operatorCookie = await login("operator", "operator-pass-123");
  viewerCookie = await login("viewer", "viewer-pass-123");
}, 180_000);

afterAll(async () => {
  await api?.close();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function post(path: string, body: unknown, cookie = operatorCookie): Promise<{ status: number; json: { data?: Record<string, unknown> } & Record<string, unknown> }> {
  const response = await fetch(`${api.url}${path}`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
  return { status: response.status, json: await response.json() as { data?: Record<string, unknown> } & Record<string, unknown> };
}

const payload = (json: { data?: Record<string, unknown> } & Record<string, unknown>) => (json.data ?? json) as Record<string, unknown>;

function withOutsideEntry(): string {
  return resignedVariant(bundle, "outside-entry.amcbundle", (_root, files) => {
    files.push({ path: outsideEntry, sha256: sha(claimedBytes), size: claimedBytes.length });
  });
}

describe("evidence bundle verification reads only its own archive", () => {
  test("the verify route answers the same whether a file outside the archive exists, matches the entry or differs", async () => {
    const forged = withOutsideEntry();
    rmSync(scratchFile, { force: true });
    const absent = await post("/api/v1/bundle/verify", { file: forged });
    writeFileSync(scratchFile, claimedBytes);
    const matching = await post("/api/v1/bundle/verify", { file: forged });
    writeFileSync(scratchFile, "other bytes of another length");
    const differing = await post("/api/v1/bundle/verify", { file: forged });
    rmSync(scratchFile, { force: true });

    for (const answer of [absent, matching, differing]) expect(answer.status).toBe(200);
    const [a, m, d] = [absent, matching, differing].map((answer) => payload(answer.json).errors as string[]);
    expect(payload(absent.json).ok).toBe(false);
    expect(a).toContain(`Manifest entry missing from archive: ${outsideEntry}`);
    expect(d).not.toContain(`File hash mismatch: ${outsideEntry}`);
    expect(d).not.toContain(`File size mismatch: ${outsideEntry}`);
    expect(m).toEqual(a);
    expect(d).toEqual(a);
  }, 60_000);

  test("the bundle gate gives the same reasons whether the outside file is absent or present", async () => {
    const forged = withOutsideEntry();
    rmSync(scratchFile, { force: true });
    const absent = await post("/api/v1/ci/gate", { bundlePath: forged, policyPath });
    writeFileSync(scratchFile, "other bytes of another length");
    const present = await post("/api/v1/ci/gate", { bundlePath: forged, policyPath });
    rmSync(scratchFile, { force: true });

    expect(absent.status).toBe(200);
    expect(present.status).toBe(200);
    const reasons = payload(absent.json).reasons as string[];
    expect(payload(absent.json).pass).toBe(false);
    expect(reasons.some((reason) => reason.includes(`Manifest entry missing from archive: ${outsideEntry}`))).toBe(true);
    expect(payload(present.json).reasons).toEqual(reasons);
  }, 60_000);

  test("an honest bundle has no file errors, and a flipped byte inside the archive is still caught", async () => {
    const honest = payload((await post("/api/v1/bundle/verify", { file: bundle })).json).errors as string[];
    expect(honest.filter((error) => /^(Manifest entry missing|File hash mismatch|File size mismatch)/.test(error))).toEqual([]);

    const root = extract(bundle);
    const target = "run.json";
    const bytes = readFileSync(join(root, target));
    bytes[bytes.length - 2]! ^= 1;
    writeFileSync(join(root, target), bytes);
    const flipped = payload((await post("/api/v1/bundle/verify", { file: pack(root, "flipped.amcbundle") })).json).errors as string[];
    expect(flipped).toContain(`File hash mismatch: ${target}`);
  }, 60_000);

  test("a viewer may not call the verify route", async () => {
    expect((await post("/api/v1/bundle/verify", { file: bundle }, viewerCookie)).status).toBe(403);
  });
});
