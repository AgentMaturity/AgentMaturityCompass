import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Desktop-only providers require both the packaged Node executable and its bundled AMC code. */
export function bundledMacResources(): string | null {
  if (process.platform !== "darwin" || process.arch !== "arm64") return null;
  const resources = resolve(dirname(process.execPath), "../..");
  if (!resources.endsWith(".app/Contents/Resources") || process.execPath !== join(resources, "runtime/bin/node")
      || !fileURLToPath(import.meta.url).startsWith(join(resources, "runtime/node_modules/agent-maturity-compass/dist") + sep)) return null;
  return resources;
}
