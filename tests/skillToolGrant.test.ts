/** The tool with which an AI starts a skill by itself is added to the signed list of tools (src/skills/skillToolGrant.ts). */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { planSkillTool, skillToolState } from "../src/skills/skillToolGrant.js";
import { loadVerifiedToolsConfigSnapshot, signToolsConfig, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";

let base: string, workspace: string, start: string;
beforeAll(() => {
  clearAgentMarkersForTest();
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-grant-")));
  workspace = join(base, "ws");
  mkdirSync(workspace);
  for (const [name, value] of Object.entries({ HOME: join(base, "home"), AMC_HOME: join(base, "amc-home"), AMC_VAULT_PASSPHRASE: "skill-grant-fixture" })) vi.stubEnv(name, value);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  start = `# These are ours.\n${readFileSync(toolsConfigPath(workspace), "utf8")}# The end.\n`;
});
beforeEach(() => { writeFileSync(toolsConfigPath(workspace), start); signToolsConfig(workspace); });
afterAll(() => { vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });
const names = () => loadVerifiedToolsConfigSnapshot(workspace).config?.tools.allowedTools.map(tool => tool.name);

it("adds one line, keeps the comments and the rest, and signs it", async () => {
  const before = names()!;
  expect(skillToolState(workspace)).toBe("missing");
  const grant = planSkillTool(workspace)!;
  expect(names()).toEqual(before);
  await grant.publish();
  expect([skillToolState(workspace), names()]).toEqual(["listed", [...before, "skill.load"]]);
  expect(loadVerifiedToolsConfigSnapshot(workspace).digestSha256).toBe(grant.after);
  const text = readFileSync(toolsConfigPath(workspace), "utf8");
  expect([text.startsWith("# These are ours.\n"), text.includes("# The end.")]).toEqual([true, true]);
  expect(planSkillTool(workspace)).toBeNull();
});

it("signs nothing for a list that does not verify", () => {
  writeFileSync(toolsConfigPath(workspace), `${start}# Somebody else was here.\n`);
  expect(skillToolState(workspace)).toBe("unverified");
  expect(() => planSkillTool(workspace)).toThrow("The signed list of tools does not verify, so AMC adds nothing to it. In a terminal, run amc tools verify.");
});

it("does not write over a list that changed after the person looked at it", async () => {
  const grant = planSkillTool(workspace)!, other = `${start}# Changed by an owner.\n`;
  writeFileSync(toolsConfigPath(workspace), other); signToolsConfig(workspace);
  await expect(grant.publish()).rejects.toThrow("The list of tools changed meanwhile");
  expect(readFileSync(toolsConfigPath(workspace), "utf8")).toBe(other);
});
