import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { fixtureSessionCookie } from "./helpers/ownerFactor.js";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import { defaultPassportPolicy } from "../src/passport/passportPolicySchema.js";
import { passportCreateForApiAsync } from "../src/passport/passportApi.js";
import { loadPassportCache, passportLatestCachePath, savePassportCache, savePassportCacheAsync, savePassportPolicy } from "../src/passport/passportStore.js";
import { studioInputError } from "../src/studio/studioInputErrors.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { valueContractInitForApi, valueInitForApi } from "../src/value/valueApi.js";
import { valueContractTemplate } from "../src/value/valueContracts.js";
import { createValueSnapshot } from "../src/value/valueReports.js";
import { loadValueSnapshot, loadVerifiedValueSnapshot, verifyValueSnapshotSignature, valueAgentContractPath, valueContractsDir, valueEventsDir, valueSchedulerPath, valueSnapshotLatestPath } from "../src/value/valueStore.js";
import { unlockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

// A scope id given to the value and passport stores must name a folder or file inside its own store. The escaping ids
// below are built from the real folders with node:path, so the file holds no literal traversal string.
const PASSPHRASE = "scope-ids-passphrase";
const previousPassphrase = process.env.AMC_VAULT_PASSPHRASE;
const roots: string[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
  process.env.AMC_VAULT_PASSPHRASE = previousPassphrase;
});

interface Fixture { base: string; workspace: string; scratch: string; url: string; owner: string; viewer: string }

function prepareWorkspace(): { base: string; workspace: string; scratch: string } {
  const base = mkdtempSync(join(tmpdir(), "amc-scope-ids-"));
  roots.push(base);
  const workspace = join(base, "workspace");
  const scratch = join(base, "scratch-outside");
  mkdirSync(workspace);
  mkdirSync(scratch);
  process.env.AMC_VAULT_PASSPHRASE = PASSPHRASE;
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });
  unlockVault(workspace, PASSPHRASE);
  valueInitForApi(workspace);
  valueContractInitForApi({ workspace, scopeType: "AGENT", scopeId: "default", type: "code-agent" });
  savePassportPolicy(workspace, defaultPassportPolicy());
  return { base, workspace, scratch };
}



async function studio(): Promise<Fixture> {
  const prepared = prepareWorkspace();
  initUsersConfig({ workspace: prepared.workspace, username: "owner", password: "owner-password" });
  addUser({ workspace: prepared.workspace, username: "viewer", roles: ["VIEWER"], password: "viewer-password" });
  const api = await startStudioApiServer({ workspace: prepared.workspace, host: "127.0.0.1", port: 0, token: "test-admin-token" });
  closers.push(() => api.close());
  return { ...prepared, url: api.url, owner: await fixtureSessionCookie(prepared.workspace, api.url, "owner", "owner-password"), viewer: await fixtureSessionCookie(prepared.workspace, api.url, "viewer", "viewer-password") };
}

async function call(url: string, cookie: string, method = "GET", body?: unknown): Promise<{ status: number; text: string }> {
  const response = await fetch(url, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, text: await response.text() };
}

/** Every file under `dir`, relative to it; [] when it does not exist. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return (readdirSync(dir, { recursive: true, withFileTypes: true }) as Array<{ name: string; parentPath: string; isFile(): boolean }>)
    .filter((entry) => entry.isFile()).map((entry) => relative(dir, join(entry.parentPath, entry.name))).sort();
}

const snapshotsDir = (workspace: string) => join(workspace, ".amc", "value", "snapshots");
const nodesSnapshotDir = (workspace: string) => join(snapshotsDir(workspace), "nodes");
const cacheDir = (workspace: string) => dirname(passportLatestCachePath(workspace, "WORKSPACE", "workspace"));
/** A passport cache id whose built name resolves to `target`/`file`.json: one piece swallows the fixed name prefix. */
const cacheIdFor = (workspace: string, target: string, file: string) => `x${sep}${relative(join(cacheDir(workspace), "latest_node_x"), target)}${sep}${file}`;
const q = (value: string) => encodeURIComponent(value);
const NOT_VALID = { code: "BAD_INPUT" };

describe("a scope id stays inside its own store", () => {
  test("the value report route refuses a node id that leaves the snapshots folder and writes nothing outside", async () => {
    const f = await studio();
    const id = relative(nodesSnapshotDir(f.workspace), f.scratch);
    const valueFolders = [join(snapshotsDir(f.workspace)), join(f.workspace, ".amc", "value", "reports")];
    const outsideValue = () => filesUnder(f.base).filter((path) => !valueFolders.some((dir) => join(f.base, path).startsWith(`${dir}${sep}`)));
    const before = outsideValue();
    const response = await call(`${f.url}/value/report?scope=node&id=${q(id)}`, f.viewer);
    expect(response.status, response.text).toBe(400);
    expect(JSON.parse(response.text)).toMatchObject(NOT_VALID);
    expect(response.text).not.toContain("scratch-outside");
    expect(readdirSync(f.scratch)).toEqual([]);
    expect(outsideValue()).toEqual(before);
  }, 120_000);

  function expectSnapshotRefused(workspace: string, scope: Parameters<typeof loadValueSnapshot>[1]) {
    expect(loadValueSnapshot(workspace, scope)).toBeNull();
    expect(loadVerifiedValueSnapshot(workspace, scope)).toBeNull();
    expect(verifyValueSnapshotSignature(workspace, scope).valid).toBe(false);
  }

  test("value verify checks the scheduler and every scope, refusing unreadable pairs without treating them as absent", async () => {
    const { workspace, scratch } = prepareWorkspace();
    const verify = (status: number, message: string) => {
      const cli = spawnSync(process.execPath, [resolve("dist/cli.js"), "value", "verify"], {
        cwd: workspace, encoding: "utf8", timeout: 60_000
      });
      expect(cli.status, cli.stdout + cli.stderr).toBe(status);
      expect(cli.stdout).toContain(message);
      expect(cli.stdout).not.toContain(scratch);
    };
    await createValueSnapshot({ workspace, scopeType: "WORKSPACE", scopeId: "workspace" });
    await createValueSnapshot({ workspace, scopeType: "NODE", scopeId: "example" });
    verify(0, "Value verify passed");
    const sig = valueSchedulerPath(workspace) + ".sig";
    const origin = join(scratch, "scheduler.sig");
    renameSync(sig, origin);
    symlinkSync(origin, sig);
    verify(1, "scheduler");
    renameSync(sig, join(scratch, "link"));
    renameSync(origin, sig);
    const folder = dirname(valueSnapshotLatestPath(workspace, { type: "NODE", id: "example" }));
    const renamed = join(dirname(folder), "another");
    renameSync(folder, renamed);
    verify(1, "snapshot");
    renameSync(renamed, folder);
    const main = dirname(valueSnapshotLatestPath(workspace, { type: "WORKSPACE", id: "workspace" }));
    renameSync(main, join(scratch, "snap"));
    symlinkSync(join(scratch, "snap"), main, "junction");
    verify(1, "snapshot");
    renameSync(main, join(scratch, "second-link"));
    renameSync(join(scratch, "snap"), main);
    const events = join(valueEventsDir(workspace), "2000-01");
    mkdirSync(events);
    writeFileSync(join(events, "events.ndjson"), "{}");
    writeFileSync(join(events, "events.ndjson.sha256"), "0".repeat(64));
    verify(1, "events hash mismatch");
  }, 350_000);

  test("an external file with a matching scope is still outside both snapshot readers", async () => {
    const { workspace, scratch } = prepareWorkspace();
    const requested = { type: "NODE" as const, id: "linked" };
    await createValueSnapshot({ workspace, scopeType: "NODE", scopeId: requested.id });
    const path = valueSnapshotLatestPath(workspace, requested);
    expect(verifyValueSnapshotSignature(workspace, requested).valid).toBe(true);
    const outside = join(scratch, "latest.json");
    renameSync(path, outside);
    symlinkSync(outside, path);
    expectSnapshotRefused(workspace, requested);
    renameSync(path, join(scratch, "link"));
    renameSync(outside, path);
    renameSync(dirname(path), join(scratch, "node"));
    symlinkSync(join(scratch, "node"), dirname(path), "junction");
    expectSnapshotRefused(workspace, requested);
  });

  test("another node cannot reuse a snapshot by an alias or a moved file", async () => {
    const { workspace } = prepareWorkspace();
    const requested = { type: "NODE" as const, id: "example" };
    await createValueSnapshot({ workspace, scopeType: "NODE", scopeId: requested.id });
    expect(() => valueSnapshotLatestPath(workspace, { ...requested, id: "other/../example" })).toThrow();
    const destination = { ...requested, id: "another" };
    const moved = valueSnapshotLatestPath(workspace, destination);
    mkdirSync(dirname(moved), { recursive: true });
    const path = valueSnapshotLatestPath(workspace, requested);
    renameSync(path, moved);
    renameSync(path + ".sig", moved + ".sig");
    expectSnapshotRefused(workspace, destination);
    await expect(createValueSnapshot({ workspace, scopeType: "NODE", scopeId: destination.id })).rejects.toThrow(/snapshot/i);
  });

  test("a node id that aliases or nests inside another node's folder is refused and leaves that node intact", async () => {
    const f = await studio();
    expect((await call(`${f.url}/value/report?scope=node&id=node-1`, f.viewer)).status).toBe(200);
    for (const id of [`other-node${sep}${relative("other-node", "node-1")}`, join("node-1", "nested.json")]) {
      const response = await call(`${f.url}/value/report?scope=node&id=${q(id)}`, f.viewer);
      expect(response.status, `${id} ${response.text}`).toBe(400);
      expect(JSON.parse(response.text)).toMatchObject(NOT_VALID);
    }
    const again = await call(`${f.url}/value/report?scope=node&id=node-1`, f.viewer);
    expect(again.status, again.text).toBe(200);
    const stored = await call(`${f.url}/value/snapshot/latest?scope=node&id=node-1`, f.viewer);
    expect(stored.status, stored.text).toBe(200);
    expect(stored.text).toContain('"id":"node-1"');
    expect(filesUnder(join(f.workspace, ".amc", "value")).filter((path) => path.includes("nested.json"))).toEqual([]);
  }, 120_000);

  test("Studio maps only the store refusals to 400 and does not echo the id", () => {
    for (const label of ["the value scope folder", "the value contracts folder", "the passport cache folder"]) {
      const mapped = studioInputError("/value/report", new Error(`path escapes ${label}: "made-up-id"`));
      expect(mapped?.status).toBe(400);
      expect(JSON.stringify(mapped?.body)).not.toContain("made-up-id");
    }
    expect(studioInputError("/federation/import", new Error("path escapes the federation package: \"x\""))).toBeNull();
    expect(studioInputError("/x", new Error("path escapes the workspace: x"))).toBeNull();
  });

  test("the value snapshot route does not read a snapshot moved outside the snapshots folder", async () => {
    const f = await studio();
    await createValueSnapshot({ workspace: f.workspace, scopeType: "NODE", scopeId: "moved-snapshot-node" });
    const honest = valueSnapshotLatestPath(f.workspace, { type: "NODE", id: "moved-snapshot-node" });
    const moved = join(f.scratch, "moved-snapshot");
    mkdirSync(moved);
    renameSync(honest, join(moved, "latest.json"));
    renameSync(`${honest}.sig`, join(moved, "latest.json.sig"));
    const id = relative(nodesSnapshotDir(f.workspace), moved);
    const response = await call(`${f.url}/value/snapshot/latest?scope=node&id=${q(id)}`, f.viewer);
    expect(response.status, response.text).toBe(400);
    expect(response.text).not.toContain("moved-snapshot-node");
  }, 120_000);

  test("the value snapshot route does not let a node id name an agent's snapshot folder", async () => {
    const f = await studio();
    await createValueSnapshot({ workspace: f.workspace, scopeType: "AGENT", scopeId: "default" });
    const agentDir = dirname(valueSnapshotLatestPath(f.workspace, { type: "AGENT", id: "default" }));
    expect(existsSync(join(agentDir, "latest.json"))).toBe(true);
    const id = relative(nodesSnapshotDir(f.workspace), agentDir);
    const response = await call(`${f.url}/value/snapshot/latest?scope=node&id=${q(id)}`, f.viewer);
    expect(response.status, response.text).toBe(400);
    expect(response.text).not.toContain("\"AGENT\"");
  }, 120_000);

  test("contract apply refuses an agent id that leaves the contracts folder and writes no pair outside", async () => {
    const f = await studio();
    const id = `${relative(join(valueContractsDir(f.workspace), "agents"), f.scratch)}${sep}contract`;
    const contract = valueContractTemplate({ scopeType: "AGENT", scopeId: "default", type: "code-agent" });
    const response = await call(`${f.url}/value/contracts/apply`, f.owner, "POST", { contract, scopeType: "AGENT", scopeId: id });
    expect(response.status, response.text).toBe(400);
    expect(JSON.parse(response.text)).toMatchObject(NOT_VALID);
    expect(readdirSync(f.scratch)).toEqual([]);
  }, 120_000);

  test("the passport cache route answers the same for an existing and a missing file outside the cache folder", async () => {
    const f = await studio();
    writeFileSync(join(f.scratch, "not-json.json"), "this is not json");
    const existing = await call(`${f.url}/passport/cache/latest?scope=node&id=${q(cacheIdFor(f.workspace, f.scratch, "not-json"))}`, f.viewer);
    const missing = await call(`${f.url}/passport/cache/latest?scope=node&id=${q(cacheIdFor(f.workspace, f.scratch, "missing-file"))}`, f.viewer);
    expect(existing.status, existing.text).toBe(400);
    expect(missing.status, missing.text).toBe(400);
    expect(existing.text).toBe(missing.text);
  }, 120_000);

  test("passport create refuses a node id that leads to another folder in the workspace", async () => {
    const f = await studio();
    const elsewhere = join(f.workspace, ".amc", "elsewhere-in-workspace");
    mkdirSync(elsewhere);
    const response = await call(`${f.url}/passport/create`, f.owner, "POST", { scopeType: "NODE", scopeId: cacheIdFor(f.workspace, elsewhere, "planted") });
    expect(response.status, response.text).toBeGreaterThanOrEqual(400);
    expect(response.status, response.text).toBeLessThan(500);
    expect(readdirSync(elsewhere)).toEqual([]);
    const outsideCache = filesUnder(f.workspace).filter((path) => path.endsWith(".json") && dirname(join(f.workspace, path)) !== cacheDir(f.workspace)
      && path.includes("planted"));
    expect(outsideCache).toEqual([]);
  }, 120_000);

  test("the cache path builder refuses an id that names another scope's cache file", () => {
    const { workspace } = prepareWorkspace();
    const id = cacheIdFor(workspace, cacheDir(workspace), "latest_agent_default");
    expect(passportLatestCachePath(workspace, "AGENT", "default")).toBe(join(cacheDir(workspace), "latest_agent_default.json"));
    expect(() => passportLatestCachePath(workspace, "NODE", id)).toThrow(/^path escapes/);
  });

  test("each builder refuses an id that leaves its folder", () => {
    const { workspace, scratch } = prepareWorkspace();
    const out = relative(nodesSnapshotDir(workspace), scratch);
    expect(() => valueSnapshotLatestPath(workspace, { type: "NODE", id: out })).toThrow(/^path escapes/);
    expect(() => valueSnapshotLatestPath(workspace, { type: "AGENT", id: out })).toThrow(/^path escapes/);
    expect(() => valueAgentContractPath(workspace, `${relative(join(valueContractsDir(workspace), "agents"), scratch)}${sep}c`)).toThrow(/^path escapes/);
    expect(() => passportLatestCachePath(workspace, "NODE", cacheIdFor(workspace, scratch, "c"))).toThrow(/^path escapes/);
  });

  test("the agent contract path refuses an id that nests a folder or steps through one", () => {
    const { workspace } = prepareWorkspace();
    expect(() => valueAgentContractPath(workspace, join("nested-folder", "contract"))).toThrow(/^path escapes the value contracts folder/);
    expect(() => valueAgentContractPath(workspace, `step-through${sep}${relative("step-through", "default")}`)).toThrow(/^path escapes the value contracts folder/);
  });

  test("contract apply refuses an agent id that nests a folder inside the contracts folder", async () => {
    const f = await studio();
    const contract = valueContractTemplate({ scopeType: "AGENT", scopeId: "default", type: "code-agent" });
    const response = await call(`${f.url}/value/contracts/apply`, f.owner, "POST", { contract, scopeType: "AGENT", scopeId: join("nested-folder", "contract") });
    expect(response.status, response.text).toBe(400);
    expect(JSON.parse(response.text)).toMatchObject(NOT_VALID);
    expect(existsSync(join(valueContractsDir(f.workspace), "agents", "nested-folder"))).toBe(false);
  }, 120_000);

  test("the passport cache writers refuse an id that leaves the cache folder and write nothing there", async () => {
    const { workspace, scratch } = prepareWorkspace();
    await passportCreateForApiAsync({ workspace, scopeType: "NODE", scopeId: "node-1" });
    const passport = loadPassportCache({ workspace, scopeType: "NODE", scopeId: "node-1" });
    expect(passport).not.toBeNull();
    const scopeId = cacheIdFor(workspace, scratch, "planted");
    await expect(savePassportCacheAsync({ workspace, scopeType: "NODE", scopeId, passport: passport! })).rejects.toThrow(/^path escapes the passport cache folder/);
    expect(() => savePassportCache({ workspace, scopeType: "NODE", scopeId, passport: passport! })).toThrow(/^path escapes the passport cache folder/);
    expect(readdirSync(scratch)).toEqual([]);
  }, 120_000);
});

describe("honest scopes behave as before", () => {
  test("workspace, node and agent scopes make, read back, apply and cache", async () => {
    const f = await studio();
    for (const query of ["scope=workspace", "scope=node&id=node-1", "scope=agent&id=default"]) {
      const report = await call(`${f.url}/value/report?${query}`, f.viewer);
      expect(report.status, `${query} ${report.text}`).toBe(200);
      const stored = await call(`${f.url}/value/snapshot/latest?${query}`, f.viewer);
      expect(stored.status, `${query} ${stored.text}`).toBe(200);
    }
    const contract = valueContractTemplate({ scopeType: "AGENT", scopeId: "default", type: "code-agent" });
    expect((await call(`${f.url}/value/contracts/apply`, f.owner, "POST", { contract, scopeType: "AGENT", scopeId: "default" })).status).toBe(200);
    expect((await call(`${f.url}/value/contracts?scope=agent&id=default`, f.owner)).status).toBe(200);
    const created = await call(`${f.url}/passport/create`, f.owner, "POST", { scopeType: "NODE", scopeId: "node-1" });
    expect(created.status, created.text).toBe(200);
    const cached = await call(`${f.url}/passport/cache/latest?scope=node&id=node-1`, f.viewer);
    expect(cached.status).toBe(200);
    expect(JSON.parse(cached.text).passport).not.toBeNull();
  }, 240_000);

  test("the builders return the same paths as before for honest ids", () => {
    const { workspace } = prepareWorkspace();
    const rel = (path: string) => relative(workspace, path).split(sep).join("/");
    expect(rel(valueSnapshotLatestPath(workspace, { type: "WORKSPACE", id: "workspace" }))).toBe(".amc/value/snapshots/workspace/latest.json");
    expect(rel(valueSnapshotLatestPath(workspace, { type: "NODE", id: "node-1" }))).toBe(".amc/value/snapshots/nodes/node-1/latest.json");
    expect(rel(valueSnapshotLatestPath(workspace, { type: "AGENT", id: "default" }))).toBe(".amc/value/snapshots/agents/default/latest.json");
    expect(rel(valueSnapshotLatestPath(workspace, { type: "NODE", id: "team.a_b" }))).toBe(".amc/value/snapshots/nodes/team.a_b/latest.json");
    expect(rel(valueAgentContractPath(workspace, "default"))).toBe(".amc/value/contracts/agents/default.yaml");
    expect(rel(valueAgentContractPath(workspace, "agent.a_b"))).toBe(".amc/value/contracts/agents/agent.a_b.yaml");
    expect(rel(passportLatestCachePath(workspace, "WORKSPACE", "workspace"))).toBe(".amc/passport/cache/latest_workspace_workspace.json");
    expect(rel(passportLatestCachePath(workspace, "NODE", "node-1"))).toBe(".amc/passport/cache/latest_node_node-1.json");
    expect(rel(passportLatestCachePath(workspace, "AGENT", "default"))).toBe(".amc/passport/cache/latest_agent_default.json");
    expect(rel(passportLatestCachePath(workspace, "NODE", "team.a_b"))).toBe(".amc/passport/cache/latest_node_team.a_b.json");
  });

  test("an agent id the existing check refuses still answers 400", async () => {
    const f = await studio();
    const response = await call(`${f.url}/value/snapshot/latest?scope=agent&id=${q(relative(nodesSnapshotDir(f.workspace), f.scratch))}`, f.viewer);
    expect(response.status).toBe(400);
    expect(JSON.parse(response.text)).toEqual({ error: "invalid agent id" });
  }, 120_000);
});
