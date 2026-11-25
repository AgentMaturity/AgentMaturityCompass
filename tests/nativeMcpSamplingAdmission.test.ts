import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { nativeMcpSamplingRun } from "../src/cli/nativeMcpSamplingRun.js";
import { prepareFileSignatureWithAuditor } from "../src/org/orgSigner.js";
import { resolveScopedMcpSelection, scopedMcpDirs } from "../src/mcp/mcpScopes.js";
import { loadNativeMcpConfiguration, nativeMcpConfigurationBytes, nativeMcpSamplingAllowed } from "../src/setup/nativeMcpConfig.js";
import { initWorkspace } from "../src/workspace.js";
import { installLayer, removeLayer, writeLayerFile } from "./helpers/managedLayer.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

const roots: string[] = [];
afterEach(() => {
  removeLayer();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-mcp-sampling-admission-")));
  roots.push(root);
  const workspace = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "amc-home"));
  mkdirSync(workspace);
  const path = join(root, "fixture.json");
  const config = { schemaVersion: 2, server: { id: "fixture", command: process.execPath, sampling: true } };
  const write = (value: unknown = config, file: string = path) => writeFileSync(file, JSON.stringify(value));
  write();
  const start = () => initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  return { root, workspace, path, config, write, start };
}

async function sign(workspace: string, path: string): Promise<void> {
  const signature = await prepareFileSignatureWithAuditor(workspace, path, readFileSync(path), "BUNDLE");
  signature.assertCurrent();
  writeFileSync(`${path}.sig`, signature.signatureBytes);
}

test("sampling accepts strict version-two config and keeps version-one configs off", () => {
  const f = fixture();
  expect(loadNativeMcpConfiguration(f.path).config).toEqual(f.config);
  const legacy = { schemaVersion: 1, server: { id: "fixture", command: process.execPath } };
  f.write(legacy);
  const loaded = loadNativeMcpConfiguration(f.path);
  expect(loaded.config).toEqual(legacy);
  expect(nativeMcpSamplingAllowed(loaded, f.workspace)).toBe(false);

  f.write({ ...f.config, schemaVersion: 1 });
  expect(() => loadNativeMcpConfiguration(f.path)).toThrow(/sampling.*schemaVersion 2/i);
  f.write({ ...f.config, server: { ...f.config.server, sampling: "true" } });
  expect(() => loadNativeMcpConfiguration(f.path)).toThrow(/sampling.*boolean/i);

  const http = { schemaVersion: 2, server: { id: "fixture", transport: "streamable-http", url: "https://mcp.example.com/mcp", origin: "https://mcp.example.com", sampling: false } };
  f.write(http);
  expect(loadNativeMcpConfiguration(f.path).config).toEqual(http);
  expect(nativeMcpSamplingAllowed(loadNativeMcpConfiguration(f.path), f.workspace)).toBe(false);
});

test("sampling refuses ambiguous keys in a version-two config", () => {
  const f = fixture();
  writeFileSync(f.path, JSON.stringify(f.config).replace('"sampling":true', '"sampling":false,"sampling":true'));
  expect(() => loadNativeMcpConfiguration(f.path)).toThrow(/duplicate/i);
});

test("sampling requires the workspace signature over the exact config bytes", async () => {
  const f = fixture();
  f.start();
  const loaded = loadNativeMcpConfiguration(f.path);
  expect(nativeMcpSamplingAllowed(loaded, f.workspace)).toBe(false);
  await sign(f.workspace, f.path);
  expect(nativeMcpSamplingAllowed(loaded, f.workspace)).toBe(true);
  expect(nativeMcpSamplingAllowed({ ...loaded }, f.workspace)).toBe(false);

  const cached = nativeMcpConfigurationBytes(loaded)!;
  cached.write(" ", 0);
  expect(nativeMcpSamplingAllowed(loaded, f.workspace)).toBe(false);
  const reviewed = loadNativeMcpConfiguration(f.path);
  writeFileSync(f.path, JSON.stringify(f.config, null, 2));
  expect(nativeMcpSamplingAllowed(reviewed, f.workspace)).toBe(false);
  expect(nativeMcpSamplingAllowed(loadNativeMcpConfiguration(f.path), f.workspace)).toBe(false);
});

test("sampling rejects a linked sidecar and prompt config loading rejects a linked config in no-follow mode", async () => {
  const f = fixture();
  f.start();
  await sign(f.workspace, f.path);
  const signature = join(f.root, "signature");
  renameSync(`${f.path}.sig`, signature);
  symlinkSync(signature, `${f.path}.sig`);
  expect(nativeMcpSamplingAllowed(loadNativeMcpConfiguration(f.path), f.workspace)).toBe(false);
  const alias = join(f.root, "alias.json");
  symlinkSync(f.path, alias);
  expect(loadNativeMcpConfiguration(alias).config).toEqual(f.config);
  expect(() => loadNativeMcpConfiguration(alias, undefined, { noFollow: true })).toThrow(/could not read/i);
});

test("both ordinary and prompt-only scoped selection refuse linked project files and sidecars", async () => {
  const f = fixture();
  f.start();
  trustFolderForTest(f.workspace);
  const dirs = scopedMcpDirs(f.workspace);
  const path = join(dirs.project, "fixture.json");
  mkdirSync(dirs.project, { recursive: true });
  f.write(f.config, path);
  await sign(f.workspace, path);
  const select = (noFollow?: boolean) => resolveScopedMcpSelection(f.workspace, ["project:fixture"], dirs, undefined,
    noFollow === undefined ? undefined : { noFollow });
  expect(select(true).paths).toEqual([path]);
  const sidecar = join(f.root, "signature");
  renameSync(`${path}.sig`, sidecar);
  symlinkSync(sidecar, `${path}.sig`);
  expect(() => select()).toThrow(/needs a valid BUNDLE signature/);
  expect(() => select(true)).toThrow(/needs a valid BUNDLE signature/);
  rmSync(`${path}.sig`);
  renameSync(sidecar, `${path}.sig`);
  rmSync(path);
  symlinkSync(f.path, path);
  expect(() => select()).toThrow(/could not read/i);
  expect(() => select(true)).toThrow(/could not read/i);
});

test("signed sampling requires trust for workspace and project folders, including a linked parent", async () => {
  const f = fixture();
  f.start();
  const path = join(f.workspace, "fixtures", "fixture.json");
  mkdirSync(dirname(path));
  f.write(f.config, path);
  await sign(f.workspace, path);
  const parentAlias = join(f.root, "linked-fixtures");
  symlinkSync(dirname(path), parentAlias);
  const paths = [path, join(parentAlias, "fixture.json")];
  for (const file of paths) expect(nativeMcpSamplingAllowed(loadNativeMcpConfiguration(file), f.workspace)).toBe(false);
  trustFolderForTest(f.workspace);
  for (const file of paths) expect(nativeMcpSamplingAllowed(loadNativeMcpConfiguration(file), f.workspace)).toBe(true);

  const project = join(f.root, "separate-project");
  for (const directory of [join(project, ".amc", "mcp"), join(project, ".amc", "mcp", "nested")]) {
    const projectConfig = join(directory, "fixture.json");
    mkdirSync(directory, { recursive: true });
    f.write(f.config, projectConfig);
    await sign(f.workspace, projectConfig);
    expect(nativeMcpSamplingAllowed(loadNativeMcpConfiguration(projectConfig), f.workspace)).toBe(false);
  }
});

test("the signed organisation floor can disable sampling and never grants it", async () => {
  const f = fixture();
  f.start();
  const loaded = loadNativeMcpConfiguration(f.path);
  installLayer({ extensions: { mcpSampling: true } });
  expect(nativeMcpSamplingAllowed(loaded, f.workspace)).toBe(false);
  await sign(f.workspace, f.path);
  expect(nativeMcpSamplingAllowed(loaded, f.workspace)).toBe(true);

  installLayer({ extensions: { mcpSampling: false } });
  expect(nativeMcpSamplingAllowed(loaded, f.workspace)).toBe(false);
  installLayer({ extensions: { workspaceMcpServers: false, mcpSampling: true } });
  expect(nativeMcpSamplingAllowed(loaded, f.workspace)).toBe(false);
  writeLayerFile("managed-policy.json", "{}");
  expect(nativeMcpSamplingAllowed(loaded, f.workspace)).toBe(false);
});

test("an existing organisation floor needs explicit sampling permission", async () => {
  const f = fixture();
  f.start();
  await sign(f.workspace, f.path);
  const loaded = loadNativeMcpConfiguration(f.path);
  const report = vi.fn<(message: string) => void>();
  const { forServer } = nativeMcpSamplingRun(false, report);
  expect(forServer(loaded, f.workspace).enabled).toBe(true);
  expect(report).not.toHaveBeenCalled();

  for (const floor of [{}, { extensions: { workspaceMcpServers: true } }]) {
    installLayer(floor);
    const handler = forServer(loaded, f.workspace);
    expect(handler.enabled).toBe(false);
    expect(report).toHaveBeenLastCalledWith(expect.stringContaining("extensions.mcpSampling: true"));
  }
  expect(report).toHaveBeenCalledTimes(2);
});

test("valid signatures cannot enable an omitted or false sampling option", async () => {
  const f = fixture();
  f.start();
  for (const server of [{ id: "fixture", command: process.execPath }, { ...f.config.server, sampling: false }]) {
    f.write({ schemaVersion: 2, server });
    await sign(f.workspace, f.path);
    expect(nativeMcpSamplingAllowed(loadNativeMcpConfiguration(f.path), f.workspace)).toBe(false);
  }
});
