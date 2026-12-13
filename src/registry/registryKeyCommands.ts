import type { Command } from "commander";
import { rotateBenchRegistryKey } from "../bench/benchRegistryServer.js";
import { assertOwnerMode } from "../mode/mode.js";
import { rotatePluginRegistryKey } from "../plugins/pluginRegistry.js";
import type { RegistryKind } from "./staticRegistry.js";

/** Registers `<plugin|bench> registry rotate-key` beside the other registry commands. */
export function registerRegistryRotateKey(registry: Command, kind: RegistryKind): void {
  registry
    .command("rotate-key")
    .description("Replace the registry signing key and re-sign the index with the new key")
    .requiredOption("--dir <dir>", "registry directory")
    .requiredOption("--registry-key <file>", "current registry private key (must match registry.pub)")
    .option("--key-out <file>", "where to write the new private key (outside the registry directory)")
    .action((opts: { dir: string; registryKey: string; keyOut?: string }) => {
      const params = { dir: opts.dir, registryKeyPath: opts.registryKey, keyOut: opts.keyOut };
      // The bench registry commands run only in owner mode; the plugin registry commands have no mode gate.
      const guard = () => assertOwnerMode(process.cwd(), "bench registry rotate-key");
      if (kind === "bench") guard();
      const out = kind === "bench" ? rotateBenchRegistryKey(params, { beforePublish: guard }) : rotatePluginRegistryKey(params);
      console.log(`Registry key rotated: ${out.pubPath}`);
      console.log(`key: ${out.keyPath}`);
      console.log(`retired fingerprint: ${out.retiredFingerprint}`);
      console.log(`fingerprint: ${out.fingerprint}`);
      console.log("Every client must pin the new fingerprint again, out of band; the old key no longer signs for this registry.");
      console.log(`Every client must also remove the retired fingerprint ${out.retiredFingerprint} from its pins and trust lists, or distrust it.`);
    });
}
