import { dirname, join, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";

/** Desktop-only providers require both the packaged Node executable and its bundled AMC code. */
export function bundledMacResources(): string | null {
  if (process.platform !== "darwin" || process.arch !== "arm64") return null;
  const resources = resolve(dirname(process.execPath), "../..");
  if (!resources.endsWith(".app/Contents/Resources") || process.execPath !== join(resources, "runtime/bin/node")
      || !fileURLToPath(import.meta.url).startsWith(join(resources, "runtime/node_modules/agent-maturity-compass/dist") + sep)) return null;
  return resources;
}

/** The Windows launcher starts the signed-in user's private, versioned engine. A CLI install is not a desktop host. */
export function isWindowsPreviewLayout(executable: string, source: string): boolean {
  const node = win32.normalize(executable);
  const engine = win32.resolve(win32.dirname(node), "../..");
  return win32.isAbsolute(executable) && win32.isAbsolute(source) &&
    win32.basename(win32.dirname(engine)) === "AMC Preview" && /^engine-[a-f0-9]{24}$/.test(win32.basename(engine)) &&
    node === win32.join(engine, "runtime/bin/node.exe") &&
    win32.normalize(source).startsWith(win32.join(engine, "runtime/node_modules/agent-maturity-compass/dist") + win32.sep);
}

export function bundledWindowsRuntime(): boolean {
  return process.platform === "win32" && (process.arch === "arm64" || process.arch === "x64") &&
    isWindowsPreviewLayout(process.execPath, fileURLToPath(import.meta.url));
}
