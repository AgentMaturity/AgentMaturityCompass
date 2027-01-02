import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { initPresets, presetsPath, resolvePreset, savePresets } from "../../src/presets/agentPresets.js";
import { reviewPresetProposal } from "../../src/presets/presetProposals.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

const LOADED_MS = 120_000;

test("the approved preview is the signed preset, and clones preserve its tool restrictions", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "preset-review-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    initPresets(workspace);
    const review = (input: unknown) => reviewPresetProposal(workspace, input);
    await expect(review({ id: "writer" })).rejects.toThrow(/Describe/);
    await expect(review({ id: "a4-writer", description: "Write" })).rejects.toThrow(/managed/);
    await expect(review({ id: "writer", clone: "missing" })).rejects.toThrow(/unmanaged signed preset/);
    const input = { id: "writer", description: " Write letters " };
    const preview = await review(input);
    expect(preview).toMatchObject({ approved: false, preset: { description: "Write letters", tools: "none" } });
    expect(resolvePreset(workspace, input.id).ok).toBe(false);
    await expect(review({ ...input, tools: "workspace" })).rejects.toThrow(/Capability overrides/);
    await expect(review({ ...input, description: "Changed", approve: preview.digest })).rejects.toThrow(/changed/);
    expect((await review({ ...input, approve: preview.digest })).approved).toBe(true);
    await expect(review(input)).rejects.toThrow(/already exists/);
    const clone = { id: "copy", clone: "writer" };
    const copy = await review(clone);
    expect(copy.preset).toEqual({ ...preview.preset, id: "copy" });
    await review({ ...clone, approve: copy.digest });
    expect(resolvePreset(workspace, "copy")).toMatchObject({ ok: true, preset: copy.preset });
    savePresets(workspace, [{ ...preview.preset, tools: "workspace" }]);
    await expect(review(clone)).rejects.toThrow(/no tools/);
    writeFileSync(presetsPath(workspace), "changed");
    await expect(review(clone)).rejects.toThrow(/Verify the workspace/);
  } finally {
    lockVault(workspace);
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true });
  }
}, LOADED_MS);
