/** Only OpenAI's verified standalone package in this user's default installation.
 * No PATH search, imported credentials, installer or automatic update. */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep, win32 } from "node:path";

export const WINDOWS_CODEX_VERSION = "0.178.0";
// https://github.com/openai/codex/releases/tag/rust-v0.178.0
// Hash of the sorted [relative POSIX path, byte count, SHA-256] rows in each verified package tarball.
// This includes every helper and library, not only bin/codex.exe. See docs/WINDOWS_PREVIEW.md.
const releases = {
  x64: { target: "x86_64-pc-windows-msvc", bytes: 590264025, digest: "f977eb055714a26fd426c96818c964778af2903bf8a950a221857beb195f2a05" },
  arm64: { target: "aarch64-pc-windows-msvc", bytes: 507989213, digest: "849aa8800991bd750e209d22764a89bcd53297dc9af8030d167124c17978472d" }
};
const notVerified = () => new Error("AMC could not verify the installed Codex package.");

/** Passive check. Resolve the installer's current junction without trusting an arbitrary linked directory. */
export function windowsCodexCandidate(home: string): string | null {
  try {
    const root = join(realpathSync.native(home), ".codex", "packages", "standalone");
    const releasesRoot = join(root, "releases");
    if (realpathSync.native(releasesRoot) !== releasesRoot) return null;
    const current = join(root, "current");
    if (!lstatSync(current).isSymbolicLink()) return null;
    // Check the junction destination as text before following it.
    const destination = readlinkSync(current);
    const link = process.platform === "win32" && destination.startsWith("\\\\?\\") ? destination.slice(4) : destination;
    if (process.platform === "win32" && !win32.isAbsolute(link)) return null;
    if (dirname(resolve(root, link)) !== releasesRoot) return null;
    const release = realpathSync.native(current);
    if (dirname(release) !== releasesRoot) return null;
    const binary = join(release, "bin", "codex.exe");
    return lstatSync(binary).isFile() && realpathSync.native(binary) === binary ? binary : null;
  } catch { return null; }
}

function signature(path: string): string {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw notVerified();
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
}

/** Verify before login status. Recheck the selection and file identities synchronously before executing.
 * An update during a reviewed turn must never switch the executable used by that turn. */
export async function checkWindowsCodex(home: string, arch: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (arch !== "x64" && arch !== "arm64") throw notVerified();
  const known = releases[arch];
  const executable = windowsCodexCandidate(home);
  if (!executable) throw notVerified();
  const root = dirname(dirname(executable));
  if (basename(root) !== WINDOWS_CODEX_VERSION + "-" + known.target) throw notVerified();
  const identities = new Map<string, string>();
  const rows: [string, number, string][] = [];
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let total = 0;
  async function visit(path: string, depth: number): Promise<void> {
    signal?.throwIfAborted();
    if (depth > 6 || identities.size >= 64 || realpathSync.native(path) !== path) throw notVerified();
    identities.set(path, signature(path));
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) await visit(join(path, name), depth + 1);
      return;
    }
    if (!stat.isFile() || rows.length >= 46 || total + stat.size > known.bytes) throw notVerified();
    const digest = createHash("sha256");
    const file = await open(path, "r");
    let bytes = 0;
    try {
      while (bytes < stat.size) {
        signal?.throwIfAborted();
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, stat.size - bytes), bytes);
        if (!bytesRead) throw notVerified();
        digest.update(buffer.subarray(0, bytesRead));
        bytes += bytesRead;
      }
    } finally { await file.close(); }
    total += bytes;
    rows.push([relative(root, path).split(sep).join("/"), bytes, digest.digest("hex")]);
  }
  await visit(root, 0);
  rows.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  if (total !== known.bytes || rows.length !== 46 ||
      createHash("sha256").update(JSON.stringify(rows)).digest("hex") !== known.digest) throw notVerified();
  signal?.throwIfAborted();
  const assertCurrent = () => {
    if (windowsCodexCandidate(home) !== executable) throw notVerified();
    for (const [path, identity] of identities) if (signature(path) !== identity) throw notVerified();
  };
  assertCurrent();
  return { executable, assertCurrent };
}
