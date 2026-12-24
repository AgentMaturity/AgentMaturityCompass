/// <reference types="node" />
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { bundledMacResources, bundledWindowsRuntime, isWindowsPreviewLayout } from "../../src/llm/providers/desktopRuntime.js";
import { checkWindowsCodex, windowsCodexCandidate, WINDOWS_CODEX_VERSION } from "../../src/llm/providers/codexWindows.js";

const roots: string[] = [];
const folder = (prefix: string) => { const path = mkdtempSync(join(tmpdir(), prefix)); roots.push(path); return path; };
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test("a source checkout cannot claim a desktop runtime or mix versioned Windows engines", () => {
  expect(bundledMacResources()).toBeNull();
  expect(bundledWindowsRuntime()).toBe(false);
  const engine = "C:/Test/AMC Preview/engine-" + "1".repeat(24) + "/runtime/";
  const node = engine + "bin/node.exe";
  const source = engine + "node_modules/agent-maturity-compass/dist/main.js";
  expect(isWindowsPreviewLayout(node, source)).toBe(true);
  expect(isWindowsPreviewLayout("bin/node.exe", source)).toBe(false);
  expect(isWindowsPreviewLayout(node, "dist/main.js")).toBe(false);
  expect(isWindowsPreviewLayout(node.replace("node.exe", "other.exe"), source)).toBe(false);
  expect(isWindowsPreviewLayout(node, source.replace("engine-1", "engine-2"))).toBe(false);
  expect(isWindowsPreviewLayout(node.replace("engine-1", "engine-z"), source)).toBe(false);
});

// These are plain path checks. The source file remains outside both proposed runtime trees.
test.each([
  ["darwin", "arm64", "/fixture/AMC.app/Contents/Resources/runtime/bin/node"],
  ["darwin", "x64", "/fixture/AMC.app/Contents/Resources/runtime/bin/node"],
  ["win32", "x64", "C:/Test/AMC Preview/engine-" + "a".repeat(24) + "/runtime/bin/node.exe"],
  ["win32", "arm64", "C:/Test/AMC Preview/engine-" + "a".repeat(24) + "/runtime/bin/node.exe"]
])("a packaged executable path alone cannot authorize source code on %s %s", (platform, arch, execPath) => {
  const runtime = Object.create(process, {
    platform: { value: platform }, arch: { value: arch }, execPath: { value: execPath }
  });
  vi.stubGlobal("process", runtime);
  try {
    expect(bundledMacResources()).toBeNull();
    expect(bundledWindowsRuntime()).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

test.each(["x64", "arm64"])("a plausible %s layout with substitute binaries cannot launch", async arch => {
  const home = realpathSync.native(folder("windows-package-"));
  const base = join(home, ".codex", "packages", "standalone");
  const cpu = arch === "x64" ? "x86_64" : "aarch64";
  const release = join(base, "releases", WINDOWS_CODEX_VERSION + "-" + cpu + "-pc-windows-msvc");
  const binary = join(release, "bin", "codex.exe");
  mkdirSync(join(release, "bin"), { recursive: true });
  await expect(checkWindowsCodex(home, arch)).rejects.toThrow("could not verify");
  symlinkSync(release, join(base, "current"), "junction");
  expect(windowsCodexCandidate(home)).toBeNull();
  writeFileSync(binary, "inert fixture");
  writeFileSync(join(release, "helper.dll"), "inert fixture");
  expect(windowsCodexCandidate(home)).toBe(binary);
  await expect(checkWindowsCodex(home, arch)).rejects.toThrow("could not verify");
  await expect(checkWindowsCodex(home, "unknown")).rejects.toThrow("could not verify");
});
