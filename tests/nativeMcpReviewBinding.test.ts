import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { registerMcpCommands } from "../src/mcp/mcpCli.js";
import { selectSupportedNativeTools } from "../src/agent/nativeToolCapabilities.js";
import { allowlistWithMcpGrants } from "../src/mcp/mcpAddReview.js";
import { listScopedMcpConfigs, resolveScopedMcpSelection, scopedMcpDirs, writeScopedMcpConfig, type McpScope } from "../src/mcp/mcpScopes.js";
import { projectNativeMcpEvidence } from "../src/mcp/nativeMcpAudit.js";
import { nativeMcpToolName } from "../src/mcp/nativeMcpClient.js";
import { prepareFileSignatureWithAuditor } from "../src/org/orgSigner.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { loadNativeMcpConfiguration, nextProjectMcpReviewGeneration, recordMcpBindingSeen, requireReviewedNativeMcpGrants, resolveNativeMcpServer } from "../src/setup/nativeMcpConfig.js";
import { highWaterPath } from "../src/keys/highWater.js";
import { nativeMcpPinLabel, nativeMcpPinState } from "../src/mcp/nativeMcpReviewPin.js";
import { initToolsConfig, loadToolsConfig, loadVerifiedToolsConfigSnapshot, toolsConfigPath, toolsConfigSigPath } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

const directories: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});
const config = { schemaVersion: 1 as const,
  server: { id: "fixture", transport: "streamable-http" as const, url: "https://fixture.invalid/mcp", origin: "https://fixture.invalid" },
  grants: [{ name: "lookup", actionClass: "READ_ONLY" as const }], expectedCatalogDigest: "a".repeat(64) };
const pinned = { ...config, pin: { catalog: { identitySha256: "b".repeat(64), resourcesSha256: "c".repeat(64),
  instructionsSha256: null, tools: [{ name: "lookup", sha256: "d".repeat(64) }] } } };
const selection = { granted: [{ name: "lookup", amcName: nativeMcpToolName("fixture", "lookup") }], skipped: [] };

function fixture(existingRoot?: string, name = "workspace") {
  const root = existingRoot ?? mkdtempSync(join(tmpdir(), "amc-mcp-review-binding-"));
  if (!existingRoot) directories.push(root);
  const workspace = join(root, name), home = join(root, "amc-home");
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "mcp-review-binding-fixture");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  trustFolderForTest(workspace);
  const dirs = scopedMcpDirs(workspace);
  async function publish(scope: McpScope, value: typeof config) {
    const written = writeScopedMcpConfig(dirs, scope, value, true);
    const bytes = readFileSync(written.path);
    const signature = await prepareFileSignatureWithAuditor(workspace, written.path, bytes, "BUNDLE");
    signature.assertCurrent();
    writeFileSync(`${written.path}.sig`, signature.signatureBytes, { mode: 0o600 });
    return { ...written, bytes, signature: signature.signatureBytes };
  }
  function signTools(digest?: string) {
    initToolsConfig(workspace, YAML.parse(allowlistWithMcpGrants(loadToolsConfig(workspace), config, selection, "READ_ONLY", digest)));
  }
  return { root, workspace, dirs, publish, signTools };
}

test("signed grants bind exact review bytes even if a user config drops pin, grants, and the signature sidecar", async () => {
  const f = fixture();
  const review = await f.publish("user", pinned);
  f.signTools(review.sha256);
  expect(loadToolsConfig(f.workspace).tools.allowedTools.find(tool => tool.name === selection.granted[0]!.amcName)?.context)
    .toMatchObject({ kind: "mcp", server: { configSha256: review.sha256 } });
  const loaded = loadNativeMcpConfiguration(review.path);
  const admitted = requireReviewedNativeMcpGrants(loaded, f.workspace, "READ_ONLY");
  expect(admitted.grants).toEqual(config.grants);
  const supported = () => selectSupportedNativeTools(loadVerifiedToolsConfigSnapshot(f.workspace), admitted.capabilities).map(tool => tool.name);
  expect(supported()).toContain(selection.granted[0]!.amcName);
  f.signTools("f".repeat(64));
  expect(supported()).not.toContain(selection.granted[0]!.amcName);
  f.signTools(review.sha256);
  rmSync(`${review.path}.sig`);
  writeFileSync(review.path, JSON.stringify({ ...config, server: { ...config.server, url: "https://fixture.invalid/another" } }));
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ reviewBindingValid: false });
  expect(() => resolveScopedMcpSelection(f.workspace, ["user:fixture"], f.dirs)).toThrow(/signed MCP grants.*configuration/i);
  expect(() => requireReviewedNativeMcpGrants(loadNativeMcpConfiguration(review.path), f.workspace, "READ_ONLY")).toThrow(/signed MCP grants.*configuration/i);
  const { grants: _grants, ...promptOnly } = config;
  writeFileSync(review.path, JSON.stringify(promptOnly));
  const refused = resolveNativeMcpServer(loadNativeMcpConfiguration(review.path).config, { workspace: f.workspace });
  await expect(refused).rejects.toThrow(/signed MCP grants.*configuration/i);
  const message = await refused.catch((error: Error) => error.message);
  const evidence = /Evidence session (mcp-pin-[a-f0-9-]+)/.exec(String(message))?.[1];
  expect(evidence).toMatch(/^mcp-pin-/);
  expect(projectNativeMcpEvidence(readNativeSessionEvents(f.workspace, evidence!))).toMatchObject([
    { serverId: "fixture", status: "launch-refused", reason: "config-binding-mismatch" },
  ]);
});

test("a stale signature sidecar blocks user config admission even without a pin or new grant digest", async () => {
  const f = fixture();
  const review = await f.publish("user", config);
  f.signTools();
  expect(resolveScopedMcpSelection(f.workspace, ["user:fixture"], f.dirs).entries[0]).toMatchObject({ signatureValid: true });
  writeFileSync(review.path, JSON.stringify({ ...config, server: { ...config.server, url: "https://fixture.invalid/another" } }));
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ signatureValid: false });
  expect(() => resolveScopedMcpSelection(f.workspace, ["user:fixture"], f.dirs)).toThrow(/valid BUNDLE signature/i);
  expect(() => requireReviewedNativeMcpGrants(loadNativeMcpConfiguration(review.path), f.workspace, "READ_ONLY")).toThrow(/valid BUNDLE signature/i);
  await expect(resolveNativeMcpServer(loadNativeMcpConfiguration(review.path).config, { workspace: f.workspace })).rejects.toThrow(/valid BUNDLE signature/i);
});

test("a valid older signed project config cannot roll back the observed generation", async () => {
  const f = fixture();
  const earlier = await f.publish("project", config);
  f.signTools();
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ rollbackStatus: "not-checkable" });
  expect(nextProjectMcpReviewGeneration(f.workspace, "fixture")).toBe(1);
  const newerConfig = { ...pinned, reviewGeneration: 1 };
  const current = await f.publish("project", newerConfig);
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ rollbackStatus: "not-checkable" });
  await resolveNativeMcpServer(loadNativeMcpConfiguration(current.path).config, { workspace: f.workspace });
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ rollbackStatus: "checked" });
  expect(nextProjectMcpReviewGeneration(f.workspace, "fixture")).toBe(2);
  const fork = await f.publish("project", { ...newerConfig, server: { ...newerConfig.server, url: "https://fixture.invalid/fork" } });
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ signatureValid: true, rollbackStatus: "refused" });
  await expect(resolveNativeMcpServer(loadNativeMcpConfiguration(fork.path).config, { workspace: f.workspace })).rejects.toThrow(/rollback/i);
  writeFileSync(earlier.path, earlier.bytes);
  writeFileSync(`${earlier.path}.sig`, earlier.signature);
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ signatureValid: true, rollbackStatus: "refused" });
  expect(() => resolveScopedMcpSelection(f.workspace, ["project:fixture"], f.dirs)).toThrow(/rollback/i);
  await expect(resolveNativeMcpServer(loadNativeMcpConfiguration(earlier.path).config, { workspace: f.workspace })).rejects.toThrow(/rollback/i);
});

test.skipIf(process.platform === "win32")("an unsafe signed tools pair cannot hide a review binding", async () => {
  const f = fixture();
  const review = await f.publish("user", pinned);
  f.signTools(review.sha256);
  const policy = toolsConfigPath(f.workspace);
  const replacement = `${policy}.other`;
  writeFileSync(replacement, readFileSync(policy));
  rmSync(policy);
  symlinkSync(replacement, policy);
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ reviewBindingValid: false });
  await expect(resolveNativeMcpServer(loadNativeMcpConfiguration(review.path).config, { workspace: f.workspace })).rejects.toThrow(/signed MCP grants/i);
});

// Variant C: strip the pin, drop the sidecar and restore an older signed tools pair whose grants carry no digest.
test("after a config-bound review, an unbound grant for that server is refused as a rollback", async () => {
  const f = fixture();
  await f.publish("user", config);
  f.signTools();
  const legacyTools = { config: readFileSync(toolsConfigPath(f.workspace)), signature: readFileSync(toolsConfigSigPath(f.workspace)) };
  const legacy = listScopedMcpConfigs(f.workspace, f.dirs).entries[0]!;
  expect(legacy).toMatchObject({ reviewBindingValid: null, rollbackStatus: null });
  expect(nativeMcpPinLabel(nativeMcpPinState(legacy.config))).toBe("reviewed before pinning");
  expect(resolveScopedMcpSelection(f.workspace, ["user:fixture"], f.dirs).entries).toHaveLength(1);

  const review = await f.publish("user", pinned);
  f.signTools(review.sha256);
  recordMcpBindingSeen(loadNativeMcpConfiguration(review.path)); // what amc mcp add records after it signs the bound grant
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ reviewBindingValid: true, rollbackStatus: "checked" });

  writeFileSync(toolsConfigPath(f.workspace), legacyTools.config);
  writeFileSync(toolsConfigSigPath(f.workspace), legacyTools.signature);
  rmSync(`${review.path}.sig`);
  writeFileSync(review.path, JSON.stringify({ ...config, server: { ...config.server, url: "https://fixture.invalid/swapped" } }));
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ reviewBindingValid: null, signatureValid: null, rollbackStatus: "refused" });
  expect(() => resolveScopedMcpSelection(f.workspace, ["user:fixture"], f.dirs)).toThrow(/rollback.*older copy/i);
  expect(() => requireReviewedNativeMcpGrants(loadNativeMcpConfiguration(review.path), f.workspace, "READ_ONLY")).toThrow(/rollback.*older copy/i);
  const refused = resolveNativeMcpServer(loadNativeMcpConfiguration(review.path).config, { workspace: f.workspace });
  await expect(refused).rejects.toThrow(/rollback/i);
  const evidence = /Evidence session (mcp-pin-[a-f0-9-]+)/.exec(String(await refused.catch((error: Error) => error.message)))?.[1];
  expect(projectNativeMcpEvidence(readNativeSessionEvents(f.workspace, evidence!))).toMatchObject([
    { serverId: "fixture", status: "launch-refused", reason: "config-rollback-refused" },
  ]);
});

test("a server never reviewed under pinning still mounts, and a machine without the mark cannot check rollback", async () => {
  const f = fixture();
  const earlier = await f.publish("project", config);
  f.signTools();
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ rollbackStatus: "not-checkable", reviewBindingValid: null });
  expect(resolveScopedMcpSelection(f.workspace, ["project:fixture"], f.dirs).entries).toHaveLength(1);

  const reviewedConfig = { ...pinned, reviewGeneration: nextProjectMcpReviewGeneration(f.workspace, "fixture") };
  const current = await f.publish("project", reviewedConfig);
  f.signTools(current.sha256);
  recordMcpBindingSeen(loadNativeMcpConfiguration(current.path));
  await resolveNativeMcpServer(loadNativeMcpConfiguration(current.path).config, { workspace: f.workspace });
  f.signTools();
  writeFileSync(earlier.path, earlier.bytes);
  writeFileSync(`${earlier.path}.sig`, earlier.signature);
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ rollbackStatus: "refused" });
  rmSync(highWaterPath());
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ signatureValid: true, rollbackStatus: "not-checkable" });
});

// Owed-tests lane (2026-11-25): the mark is written by sign and by the first accepted mount, keyed by the config folder.
const unboundSwap = { ...config, server: { ...config.server, url: "https://fixture.invalid/swapped" } };

test("the first mount of a bound, pinned, signed project config records the mark; a pre-pinning copy put back is then refused", async () => {
  const f = fixture();
  const legacy = await f.publish("project", unboundSwap);
  f.signTools();
  const legacyTools = { config: readFileSync(toolsConfigPath(f.workspace)), signature: readFileSync(toolsConfigSigPath(f.workspace)) };
  await resolveNativeMcpServer(loadNativeMcpConfiguration(legacy.path).config, { workspace: f.workspace }); // no mark for an unpinned mount
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ reviewBindingValid: null, rollbackStatus: "not-checkable" });

  const review = await f.publish("project", pinned); // arrived through git: no mcp add on this machine
  f.signTools(review.sha256);
  const restore = () => {
    writeFileSync(legacy.path, legacy.bytes); writeFileSync(`${legacy.path}.sig`, legacy.signature);
    writeFileSync(toolsConfigPath(f.workspace), legacyTools.config); writeFileSync(toolsConfigSigPath(f.workspace), legacyTools.signature);
  };
  restore();
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ rollbackStatus: "not-checkable" }); // no mark yet

  writeFileSync(review.path, review.bytes); writeFileSync(`${review.path}.sig`, review.signature); f.signTools(review.sha256);
  await resolveNativeMcpServer(loadNativeMcpConfiguration(review.path).config, { workspace: f.workspace });
  restore();
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ signatureValid: true, rollbackStatus: "refused" });
  await expect(resolveNativeMcpServer(loadNativeMcpConfiguration(legacy.path).config, { workspace: f.workspace })).rejects.toThrow(/rollback/i);

  // A fresh review (new pinned bytes bound in the signed policy) is admitted after the mark.
  const again = await f.publish("project", { ...pinned, server: { ...pinned.server, url: "https://fixture.invalid/reviewed-again" } });
  f.signTools(again.sha256);
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ reviewBindingValid: true, signatureValid: true });
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]!.rollbackStatus).not.toBe("refused");
  expect(resolveScopedMcpSelection(f.workspace, ["project:fixture"], f.dirs).entries).toHaveLength(1);
});

test("amc mcp sign records the mark for a pinned config whose grants are bound", async () => {
  const f = fixture();
  const written = writeScopedMcpConfig(f.dirs, "project", pinned, true);
  f.signTools(written.sha256);
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(" ")); });
  const cwd = process.cwd();
  process.chdir(f.workspace);
  try {
    const program = new Command(); program.exitOverride(); registerMcpCommands(program);
    await program.parseAsync(["node", "amc", "mcp", "sign", "fixture", "--scope", "project", "--expect-digest", written.sha256, "--json"]);
  } finally { process.chdir(cwd); process.exitCode = undefined; }
  expect(JSON.parse(out.join("\n"))).toMatchObject({ ok: true, id: "fixture", sha256: written.sha256 });
  await f.publish("project", unboundSwap);
  f.signTools();
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ signatureValid: true, reviewBindingValid: null, rollbackStatus: "refused" });
});

test("a user-scope mark applies in every workspace; a project-scope mark only in its own", async () => {
  const a = fixture();
  const review = await a.publish("user", pinned);
  a.signTools(review.sha256);
  await resolveNativeMcpServer(loadNativeMcpConfiguration(review.path).config, { workspace: a.workspace });
  const project = await a.publish("project", { ...pinned, server: { ...pinned.server, id: "local" } });
  initToolsConfig(a.workspace, YAML.parse(allowlistWithMcpGrants(loadToolsConfig(a.workspace), { ...config, server: { ...config.server, id: "local" } },
    { granted: [{ name: "lookup", amcName: nativeMcpToolName("local", "lookup") }], skipped: [] }, "READ_ONLY", project.sha256)));
  await resolveNativeMcpServer(loadNativeMcpConfiguration(project.path).config, { workspace: a.workspace });

  const b = fixture(a.root, "second");
  expect(b.dirs.user).toBe(a.dirs.user);
  writeFileSync(review.path, JSON.stringify(unboundSwap)); // the shared user file put back to a pre-pinning copy
  rmSync(`${review.path}.sig`);
  b.signTools(); // b's grants predate pinning
  const local = await b.publish("project", { ...config, server: { ...config.server, id: "local" } });
  initToolsConfig(b.workspace, YAML.parse(allowlistWithMcpGrants(loadToolsConfig(b.workspace), { ...config, server: { ...config.server, id: "local" } },
    { granted: [{ name: "lookup", amcName: nativeMcpToolName("local", "lookup") }], skipped: [] }, "READ_ONLY")));
  const entries = Object.fromEntries(listScopedMcpConfigs(b.workspace, b.dirs).entries.map(entry => [`${entry.scope}:${entry.id}`, entry]));
  expect(entries["user:fixture"]).toMatchObject({ reviewBindingValid: null, rollbackStatus: "refused" });
  expect(() => resolveScopedMcpSelection(b.workspace, ["user:fixture"], b.dirs)).toThrow(/rollback.*older copy/i);
  expect(entries["project:local"]).toMatchObject({ reviewBindingValid: null, signatureValid: true, rollbackStatus: "not-checkable" });
  await resolveNativeMcpServer(loadNativeMcpConfiguration(local.path).config, { workspace: b.workspace });
});

test("user-scope rollbackStatus is null before pinning, not-checkable without the mark and checked with it", async () => {
  const f = fixture();
  await f.publish("user", config);
  f.signTools();
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ rollbackStatus: null });
  const review = await f.publish("user", pinned);
  f.signTools(review.sha256);
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ reviewBindingValid: true, rollbackStatus: "not-checkable" });
  recordMcpBindingSeen(loadNativeMcpConfiguration(review.path));
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ reviewBindingValid: true, rollbackStatus: "checked" });
  writeFileSync(highWaterPath(), "not json");
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ rollbackStatus: "refused" }); // unreadable state refuses
});
