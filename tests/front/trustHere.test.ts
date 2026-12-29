import { Command } from "commander";
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { registerAutomationCommands } from "../../src/cli-automation-commands.js";
import { ensureSigningKeys } from "../../src/crypto/keys.js";
import { keysetAnchoring } from "../../src/keys/keyset.js";
import { workspaceTrustVerdict } from "../../src/security/workspaceTrust.js";
import { initToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";

const prompt = vi.hoisted(() => vi.fn());
vi.mock("inquirer", async importOriginal => {
  const original = await importOriginal<typeof import("inquirer")>();
  return { ...original, default: { ...original.default, prompt } };
});
const original = process.argv;
afterEach(() => { process.argv = original; vi.restoreAllMocks(); vi.unstubAllEnvs(); });

test.each(["yes", "no", "changed", "known", "not listed"])("bare amc asks a person before using a copied folder (%s)", async answer => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-trust-here-")));
  const local = join(root, "local"), folder = answer === "known" ? local : join(root, "copy");
  try {
    clearAgentMarkersForTest();
    for (const variable of ["AMC_NO_MENU", "CI", "GITHUB_ACTIONS", "AMC_TRUST_WORKSPACE"]) vi.stubEnv(variable, "");
    ensureSigningKeys(local);
    initToolsConfig(local);
    writeFileSync(join(local, "AGENTS.md"), "Confirm before making a change.");
    if (folder !== local) cpSync(local, folder, { recursive: true });
    if (answer === "not listed") writeFileSync(join(folder, ".amc/agents"), "This is no folder.");
    vi.spyOn(process, "cwd").mockReturnValue(folder);
    prompt.mockReset().mockImplementation(async () => {
      if (answer === "changed") writeFileSync(join(folder, "AGENTS.md"), "Different text.");
      return { trust: answer !== "no" };
    });
    const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const program = new Command(), chat = vi.fn();
    program.command("chat").action(chat);
    process.argv = ["node", "amc"];
    const input = process.stdin.isTTY, output = process.stdout.isTTY;
    try {
      process.stdin.isTTY = true;
      process.stdout.isTTY = true;
      registerAutomationCommands(program, vi.fn());
      const opening = program.parseAsync(process.argv);
      if (answer === "no") await expect(opening).rejects.toThrow("amc trust workspace");
      else if (answer === "changed") await expect(opening).rejects.toThrow("changed");
      else if (answer === "not listed") await expect(opening).rejects.toThrow(/could not list everything in this folder\..*To trust it later, type amc trust workspace\./);
      else await opening;
    } finally { process.stdin.isTTY = input; process.stdout.isTTY = output; }
    const admitted = answer === "yes" || answer === "known";
    expect(chat).toHaveBeenCalledTimes(Number(admitted));
    // Only a yes takes the keys of the folder over.
    expect(keysetAnchoring(folder).state).toBe({ yes: "adopted-unanchored", known: "committed" }[answer] ?? "none");
    expect(workspaceTrustVerdict(folder).state).toBe(admitted ? "trusted" : "first-use");
    if (answer === "known" || answer === "not listed") expect(prompt).not.toHaveBeenCalled();
    else {
      expect(prompt).toHaveBeenCalledWith([expect.objectContaining({ default: false, message: "Trust this folder on this computer?" })]);
      const words = said.mock.calls.flat().join("");
      expect(words).toContain("AGENTS.md");
      expect(words).toContain("\nCheck .amc/tools.yaml first. Its rules would apply with your rights.\n"); // The folder has no .amc/agents.yaml.
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
