import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname } from "node:path";
import { codexRequirement, installed } from "../../llm/providers/codexApp.js";

export function helperEnv(home: string): Record<string, string> {
  return { HOME: home, PATH: "/usr/bin:/bin", LC_ALL: "C" };
}

// Check each component. The system Applications directory is writable by Mac administrators.
function identity(): string {
  if (realpathSync.native(installed) !== installed) throw new Error();
  const ids = [];
  for (let p: string = installed; p !== "/"; p = dirname(p)) {
    const s = lstatSync(p, { bigint: true });
    const applications = p === "/Applications" && s.uid === 0n && s.gid === 80n;
    if (
      (p === installed ? !s.isFile() || s.nlink !== 1n : !s.isDirectory()) ||
      (s.uid !== 0n && s.uid !== BigInt(process.getuid!())) ||
      s.mode & (applications ? 0o002n : 0o022n)
    )
      throw new Error();
    ids.push([s.dev, s.ino, s.ctimeNs, s.mode].join("/"));
  }
  return ids.join(":");
}

export function macInstallation(): { path: string; home: string; current: () => boolean } | null {
  if (process.platform !== "darwin") return null;
  try {
    const home = userInfo().homedir;
    if (home !== process.env.HOME) return null;
    const before = identity();
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", codexRequirement, installed], {
      cwd: "/",
      env: helperEnv(home),
      timeout: 12000,
      killSignal: "SIGKILL",
      stdio: "ignore",
      shell: false,
    });
    const current = () => {
      try {
        return identity() === before;
      } catch {
        return false;
      }
    };
    return current() ? { path: installed, home, current } : null;
  } catch {
    return null;
  }
}
