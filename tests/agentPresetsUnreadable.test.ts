import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { presetsPath, readPresets, savePresets } from "../src/presets/agentPresets.js";

/**
 * The presets file that composes agents: one that cannot be read, or whose signature cannot be read, is refused with the
 * reason and composes nothing; a signature that cannot be written leaves a named, incomplete publication.
 */
const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function workspace(): string {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "agent-presets-unreadable");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-presets-unreadable-")));
  dirs.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  return dir;
}
const reviewer = { id: "reviewer", description: "a read-only reviewer", model: "claude-opus-4-6", providerId: "anthropic", maxSteps: 8, tools: "workspace" };

describe("agent presets that cannot be read", () => {
  it("refuses a presets path that is not a readable file", () => {
    const dir = workspace();
    mkdirSync(presetsPath(dir));
    const read = readPresets(dir);
    expect(read.ok).toBe(false);
    expect(read.ok ? "" : read.reason).toMatch(new RegExp(`^${presetsPath(dir).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} could not be read: Error: EISDIR`));
  });

  it("refuses presets whose signature file cannot be read, naming the failure", () => {
    const dir = workspace();
    savePresets(dir, [reviewer]);
    rmSync(`${presetsPath(dir)}.sig`);
    mkdirSync(`${presetsPath(dir)}.sig`);
    const read = readPresets(dir);
    expect(read.ok).toBe(false);
    expect(read.ok ? "" : read.reason).toContain("failed signature verification (Error: EISDIR");
    expect(read.ok ? "" : read.reason).toContain("refusing to compose an agent it may define");
  });

  it("refuses to publish over a signature path that is not a regular file, writing nothing", () => {
    const dir = workspace();
    mkdirSync(`${presetsPath(dir)}.sig`, { recursive: true });
    expect(() => savePresets(dir, [reviewer])).toThrow("signed pair member must be a regular file");
    expect(existsSync(presetsPath(dir))).toBe(false);
  });
});
