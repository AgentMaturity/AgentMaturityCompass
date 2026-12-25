import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isWindowsPreviewLayout } from "../../src/llm/providers/desktopRuntime.js";
import { checkWindowsCodex, windowsCodexCandidate } from "../../src/llm/providers/codexWindows.js";

test("only the AMC Windows preview layout can offer a desktop connection", () => {
  const engine = "C:/Users/Example User/AppData/Local/AMC Preview/engine-" + "d".repeat(24);
  const runtime = engine + "/runtime";
  const node = runtime + "/bin/node.exe";
  const modulePath = runtime + "/node_modules/agent-maturity-compass/dist/llm/providers/desktopRuntime.js";
  expect(isWindowsPreviewLayout(node, modulePath)).toBe(true);
  expect(isWindowsPreviewLayout("C:/Program Files/nodejs/node.exe", modulePath)).toBe(false);
  expect(isWindowsPreviewLayout(node, modulePath.replace("/dist/", "/dist-old/"))).toBe(false);
  expect(isWindowsPreviewLayout(node, modulePath.replace("engine-d", "engine-e"))).toBe(false);
  expect(isWindowsPreviewLayout(node.replace("AMC Preview", "CLI"), modulePath.replace("AMC Preview", "CLI"))).toBe(false);
});

describe("a standalone Windows Codex installation", () => {
  let home: string, base: string, release: string;
  beforeEach(() => {
    home = realpathSync.native(mkdtempSync(join(tmpdir(), "codex fixture ")));
    base = join(home, ".codex", "packages", "standalone");
    release = join(base, "releases", "0.178.0-x86_64-pc-windows-msvc");
    mkdirSync(join(release, "bin"), { recursive: true });
    writeFileSync(join(release, "bin", "codex.exe"), "Fictional test file. Never executed.");
  });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  test("a default installer junction is only a candidate until the package has been verified", async () => {
    expect(windowsCodexCandidate(home)).toBeNull();
    symlinkSync(release, join(base, "current"), "junction");
    expect(windowsCodexCandidate(home)).toBe(join(release, "bin", "codex.exe"));
    await expect(checkWindowsCodex(home, "x64")).rejects.toThrow();
    await expect(checkWindowsCodex(home, "arm64")).rejects.toThrow();
    await expect(checkWindowsCodex(home, "ia32")).rejects.toThrow();
    await expect(checkWindowsCodex(home, "x64", AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  });

  test("a copy outside the standalone releases directory stays unavailable", () => {
    const other = join(home, "unrelated version");
    mkdirSync(join(other, "bin"), { recursive: true });
    writeFileSync(join(other, "bin", "codex.exe"), "Test file");
    symlinkSync(other, join(base, "current"), "junction");
    expect(windowsCodexCandidate(home)).toBeNull();
  });
});

// Optional file verification only. Provide a fixture root with the exact OpenAI packages
// in disposable x64/Example User and arm64/Example User profiles. No process is launched.
const fixtureRoot = process.env.AMC_TEST_WINDOWS_CODEX_PACKAGES;
test.runIf(fixtureRoot)("the Windows verifier accepts the complete official packages only for their processor", async () => {
  for (const arch of ["x64", "arm64"] as const) {
    const home = join(fixtureRoot!, arch, "Example User");
    const checked = await checkWindowsCodex(home, arch);
    expect(checked.executable).toBe(windowsCodexCandidate(home));
    checked.assertCurrent();
    await expect(checkWindowsCodex(home, arch === "x64" ? "arm64" : "x64")).rejects.toThrow();
  }
}, 60_000);
