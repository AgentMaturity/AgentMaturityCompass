import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { fixtureSessionCookie } from "./helpers/ownerFactor.js";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import { NOTARY_DIR_REFUSED, NOTARY_WORKSPACE_REFUSED } from "../src/api/cryptoRouter.js";
import { notaryInitCli, notaryStatusCliAsync } from "../src/notary/notaryCli.js";
import { defaultNotaryConfig, saveNotaryConfig } from "../src/notary/notaryConfigStore.js";
import { verifyNotaryLog } from "../src/notary/notaryLog.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initWorkspace } from "../src/workspace.js";

// Over HTTP the notary routes use the server process's own notary folder; a request that names one is refused before
// anything is read from it, so a notary.yaml placed in a caller's folder never starts its configured command.
const roots: string[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

interface Fixture {
  url: string;
  workspace: string;
  serverNotary: string;
  scratch: string;
  marker: string;
  owner: string;
  operator: string;
  viewer: string;
}



async function fixture(options: { externalServerSigner?: boolean } = {}): Promise<Fixture> {
  const base = mkdtempSync(join(tmpdir(), "amc-notary-routes-"));
  roots.push(base);
  const workspace = join(base, "workspace");
  const serverNotary = join(base, "server-notary");
  const scratch = join(base, "scratch-outside");
  mkdirSync(workspace);
  mkdirSync(scratch);
  vi.stubEnv("AMC_NOTARY_DIR", serverNotary);
  vi.stubEnv("AMC_NOTARY_PASSPHRASE", "throwaway-notary-passphrase");
  if (options.externalServerSigner === true) {
    const script = resolve(process.cwd(), "scripts", "fake-external-signer.mjs");
    const keyFile = join(base, "fake-signer.key");
    vi.stubEnv("AMC_FAKE_SIGNER_PRIVATE_KEY_FILE", keyFile);
    const generated = spawnSync(process.execPath, [script, "keygen", "--private", keyFile, "--public", join(base, "fake-signer.pub")], { encoding: "utf8" });
    expect(generated.status).toBe(0);
    await notaryInitCli({ notaryDir: serverNotary, externalSignerCommand: process.execPath, externalSignerArgs: [script] });
  } else {
    await notaryInitCli({ notaryDir: serverNotary });
  }
  // A notary.yaml in a folder the caller chose, whose external signer writes a marker file and fails.
  const marker = join(scratch, "marker-ran");
  const markerScript = join(scratch, "write-marker.mjs");
  writeFileSync(markerScript, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\nprocess.exit(1);\n`);
  const scratchConfig = defaultNotaryConfig();
  scratchConfig.notary.backend = { type: "EXTERNAL_SIGNER", command: process.execPath, args: [markerScript] };
  saveNotaryConfig(scratch, scratchConfig);

  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace, username: "owner", password: "owner-password" });
  addUser({ workspace, username: "operator", roles: ["OPERATOR"], password: "operator-password" });
  addUser({ workspace, username: "viewer", roles: ["VIEWER"], password: "viewer-password" });
  const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "test-admin-token" });
  closers.push(() => api.close());
  return {
    url: api.url, workspace, serverNotary, scratch, marker,
    owner: await fixtureSessionCookie(workspace, api.url, "owner", "owner-password"),
    operator: await fixtureSessionCookie(workspace, api.url, "operator", "operator-password"),
    viewer: await fixtureSessionCookie(workspace, api.url, "viewer", "viewer-password")
  };
}

async function call(url: string, cookie: string, method = "GET", body?: unknown): Promise<{ status: number; json: Record<string, any> }> {
  const response = await fetch(url, { method, headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, json: await response.json() as Record<string, any> };
}

function expectRefused(reply: { status: number; json: Record<string, any> }): void {
  expect(reply.status).toBe(400);
  expect(reply.json.error).toBe(NOTARY_DIR_REFUSED);
  expect(String(reply.json.error)).toContain("notaryDir");
}

const withField = (path: string, folder: string) => `${path}?notaryDir=${encodeURIComponent(folder)}`;

describe("the notary HTTP routes use the server's own notary folder", () => {
  test("a viewer's status read that names a folder is refused and starts no command there", async () => {
    const f = await fixture();
    expectRefused(await call(withField(`${f.url}/api/v1/crypto/notary/status`, f.scratch), f.viewer));
    expect(existsSync(f.marker)).toBe(false);
  }, 60_000);

  test("a viewer's public key read that names a folder is refused and starts no command there", async () => {
    const f = await fixture();
    expectRefused(await call(withField(`${f.url}/api/v1/crypto/notary/pubkey`, f.scratch), f.viewer));
    expect(existsSync(f.marker)).toBe(false);
  }, 60_000);

  test("a viewer's log verification that names a folder is refused", async () => {
    const f = await fixture();
    expectRefused(await call(withField(`${f.url}/api/v1/crypto/notary/log-verify`, f.scratch), f.viewer));
  }, 60_000);

  test("an empty folder value is refused too", async () => {
    const f = await fixture();
    expectRefused(await call(`${f.url}/api/v1/crypto/notary/status?notaryDir=`, f.viewer));
  }, 60_000);

  test("an owner's sign request that names a folder, or sends it as null, is refused before anything runs", async () => {
    const f = await fixture();
    const inFile = join(f.workspace, "payload.txt");
    const outFile = join(f.workspace, "payload.sig.json");
    writeFileSync(inFile, "payload to sign");
    for (const notaryDir of [f.scratch, null]) {
      expectRefused(await call(`${f.url}/api/v1/crypto/notary/sign`, f.owner, "POST", { kind: "BUNDLE", inFile, outFile, notaryDir }));
      expect(existsSync(f.marker)).toBe(false);
      expect(existsSync(outFile)).toBe(false);
    }
  }, 60_000);

  test("an owner's crypto attestation that names a folder is refused and writes no bundle", async () => {
    const f = await fixture();
    const outFile = join(f.workspace, "crypto.amcattest");
    expectRefused(await call(`${f.url}/api/v1/crypto/notary/attest`, f.owner, "POST", { outFile, notaryDir: f.scratch }));
    expect(existsSync(f.marker)).toBe(false);
    expect(existsSync(outFile)).toBe(false);
  }, 60_000);

  test("an owner's crypto attestation that names a workspace, or sends it as null, is refused and writes no bundle", async () => {
    const f = await fixture();
    const outFile = join(f.workspace, "named-workspace.amcattest");
    for (const workspace of [f.scratch, null]) {
      const reply = await call(`${f.url}/api/v1/crypto/notary/attest`, f.owner, "POST", { outFile, workspace });
      expect(reply.status).toBe(400);
      expect(reply.json.error).toBe(NOTARY_WORKSPACE_REFUSED);
      expect(existsSync(outFile)).toBe(false);
    }
  }, 60_000);

  test("an operator's export attestation that names a folder is refused and writes no bundle", async () => {
    const f = await fixture();
    const outFile = join(f.workspace, "export.amcattest");
    expectRefused(await call(`${f.url}/api/v1/attest/notary`, f.operator, "POST", { outFile, notaryDir: f.scratch }));
    expect(existsSync(f.marker)).toBe(false);
    expect(existsSync(outFile)).toBe(false);
  }, 60_000);

  test("without the field a viewer reads status, public key and log verification of the server folder", async () => {
    const f = await fixture();
    const status = await call(`${f.url}/api/v1/crypto/notary/status`, f.viewer);
    expect(status.status).toBe(200);
    expect(status.json.data).toMatchObject({ ready: true, fingerprint: (await notaryStatusCliAsync({ notaryDir: f.serverNotary })).fingerprint });
    expect(JSON.stringify(status.json)).not.toContain(f.serverNotary);
    const pubkey = await call(`${f.url}/api/v1/crypto/notary/pubkey`, f.viewer);
    expect(pubkey.status).toBe(200);
    expect(pubkey.json.data.fingerprint).toBe(status.json.data.fingerprint);
    expect(pubkey.json.data).not.toHaveProperty("notaryDir");
    const log = await call(`${f.url}/api/v1/crypto/notary/log-verify`, f.viewer);
    expect(log.status).toBe(200);
    expect(log.json.data.ok).toBe(true);
  }, 60_000);

  test("without the field sign and both attestations use the server folder and write into the workspace", async () => {
    const f = await fixture();
    const before = verifyNotaryLog(f.serverNotary).count;
    const inFile = join(f.workspace, "payload.txt");
    const signed = join(f.workspace, "payload.sig.json");
    writeFileSync(inFile, "payload to sign");
    expect((await call(`${f.url}/api/v1/crypto/notary/sign`, f.owner, "POST", { kind: "BUNDLE", inFile, outFile: signed })).status).toBe(201);
    expect(JSON.parse(readFileSync(signed, "utf8"))).toBeTypeOf("object");
    expect(verifyNotaryLog(f.serverNotary).count).toBe(before + 1);
    const cryptoBundle = join(f.workspace, "crypto.amcattest");
    expect((await call(`${f.url}/api/v1/crypto/notary/attest`, f.owner, "POST", { outFile: cryptoBundle })).status).toBe(201);
    expect(existsSync(cryptoBundle)).toBe(true);
    const exportBundle = join(f.workspace, "export.amcattest");
    expect((await call(`${f.url}/api/v1/attest/notary`, f.operator, "POST", { outFile: exportBundle })).status).toBe(200);
    expect(existsSync(exportBundle)).toBe(true);
  }, 60_000);

  test("an external signer the operator configured in the server folder still answers status", async () => {
    const f = await fixture({ externalServerSigner: true });
    const status = await call(`${f.url}/api/v1/crypto/notary/status`, f.viewer);
    expect(status.status).toBe(200);
    expect(status.json.data).toMatchObject({ ready: true, backend: "EXTERNAL_SIGNER" });
  }, 60_000);

  test("a direct call still reports the folder it names, as the command line option does", async () => {
    const f = await fixture();
    const other = join(f.scratch, "..", "another-notary");
    await notaryInitCli({ notaryDir: other });
    expect(await notaryStatusCliAsync({ notaryDir: other })).toMatchObject({ notaryDir: resolve(other), ready: true });
  }, 60_000);
});
