import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The native shell's sandbox policy from the signed tools file: what it refuses to build. The verified tools snapshot
 * is a stand-in carrying the shell's signed definition; path handling and refusals are the real code.
 */
const signed = vi.hoisted(() => ({ bash: undefined as Record<string, unknown> | undefined }));
vi.mock("../src/toolhub/toolhubValidators.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/toolhub/toolhubValidators.js")>()),
  loadVerifiedToolsConfigSnapshot: () => ({ signatureValid: true, digestSha256: "d".repeat(64),
    config: { tools: { version: 1, denyByDefault: true, allowedTools: signed.bash === undefined ? [] : [signed.bash] } } })
}));
const { nativeShellSandboxPolicy } = await import("../src/sandbox/nativeSandboxPolicy.js");

let workspace: string;
beforeEach(() => { workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-shell-policy-"))); signed.bash = undefined; });
afterEach(() => { vi.unstubAllEnvs(); rmSync(workspace, { recursive: true, force: true }); });
const bash = (nativeSandbox: Record<string, unknown>) => { signed.bash = { name: "bash", actionClass: "WRITE_HIGH", nativeSandbox: { kind: "os-native", writableDirectories: [], ...nativeSandbox } }; };

describe("nativeShellSandboxPolicy", () => {
  it("refuses a workspace that does not exist and a policy without the shell", () => {
    expect(() => nativeShellSandboxPolicy(join(workspace, "missing"), 1_000)).toThrow("Native shell requires an existing selected workspace.");
    expect(() => nativeShellSandboxPolicy(workspace, 1_000)).toThrow("Native shell is absent from the signed tools policy.");
  });

  it("refuses readDeny entries with wildcards or that name the workspace or a parent of it", () => {
    bash({ readDeny: ["secrets/*.pem"] });
    expect(() => nativeShellSandboxPolicy(workspace, 1_000)).toThrow("Native shell readDeny entries are exact paths without wildcards.");
    for (const entry of [".", ".."]) {
      bash({ readDeny: [entry] });
      expect(() => nativeShellSandboxPolicy(workspace, 1_000), entry).toThrow("Native shell readDeny cannot name the workspace or a parent of it.");
    }
  });

  it("resolves readDeny entries in the home folder and the workspace, a missing one by name", () => {
    vi.stubEnv("HOME", join(workspace, "home"));
    mkdirSync(join(workspace, "home"));
    bash({ readDeny: ["~/.ssh", "not-there.txt"] });
    expect(nativeShellSandboxPolicy(workspace, 1_000).readDeny).toEqual([join(workspace, "home", ".ssh"), join(workspace, "not-there.txt")]);
  });

  it("refuses a write grant that contains the home folder", () => {
    mkdirSync(join(workspace, "grant", "home"), { recursive: true });
    vi.stubEnv("HOME", join(workspace, "grant", "home"));
    bash({ writableDirectories: ["grant"] });
    expect(() => nativeShellSandboxPolicy(workspace, 1_000)).toThrow("Native shell write grants cannot contain your home directory.");
  });
});
