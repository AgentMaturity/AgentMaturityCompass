import { execFileSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";

// Include edits and new contributor files, but leave ignored local archives out of release checks.
// A source export without Git metadata uses the caller's filesystem walk.
export function repositoryDocFiles(root, directory, extension) {
  if (!existsSync(join(root, ".git"))) return null;
  const paths = execFileSync("git", [
    "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", directory + "/"
  ], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return paths.split("\0").filter((path) =>
    extension.test(path) && lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile()
  );
}
