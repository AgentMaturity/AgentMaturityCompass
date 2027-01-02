import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { expect, test, vi } from "vitest";
import { initBenchRegistry, verifyBenchRegistry } from "../../src/bench/benchRegistryServer.js";
import { initPluginRegistry, verifyPluginRegistry } from "../../src/plugins/pluginRegistry.js";
import { registerRegistryRotateKey } from "../../src/registry/registryKeyCommands.js";
import { pinnedTrust } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;

test.each(["bench", "plugin"] as const)("%s rotation publishes a new index and tells clients which pin to retire", async kind => {
  const root = mkdtempSync(join(tmpdir(), "rotate-index-"));
  vi.stubEnv("AMC_HOME", join(root, "home"));
  const dir = join(root, "registry");
  const output: string[] = [];
  const capture = vi.spyOn(console, "log").mockImplementation((line: string) => { output.push(line); });
  try {
    const init = kind === "bench" ? initBenchRegistry : initPluginRegistry;
    const verify = kind === "bench" ? verifyBenchRegistry : verifyPluginRegistry;
    const old = init({ dir, registryId: "local" });
    const pin = () => pinnedTrust([{ publicKeyPem: readFileSync(old.pubPath, "utf8"), purposes: ["artifact-seal"] }]);
    const prior = pin();
    const command = new Command().exitOverride();
    registerRegistryRotateKey(command, kind);
    await command.parseAsync(["rotate-key", "--dir", dir, "--registry-key", old.keyPath, "--key-out", join(root, "next.key")], { from: "user" });
    const index = JSON.parse(readFileSync(old.indexPath, "utf8")) as { registry: { issuerFingerprint: string } };
    expect(index.registry.issuerFingerprint).not.toBe(old.fingerprint);
    expect(verify(dir, prior).ok).toBe(false);
    expect(verify(dir, pin()).ok).toBe(true);
    expect(output).toContain("fingerprint: " + index.registry.issuerFingerprint);
    expect(output).toContain("retired fingerprint: " + old.fingerprint);
    expect(output.join("\n")).toMatch(/pin the new fingerprint again, out of band/);
  } finally {
    capture.mockRestore();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, LOADED_MS);
