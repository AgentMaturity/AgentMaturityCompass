import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A hook script for the file tools' write helper (src/tools/builtin/pinnedWriteHelper.ts). The helper runs it as
 * `node <script> <point>` at each point between a check and the system call it guards (`<op>:mkdir:<folder>`,
 * `<op>:enter:<folder>`, `<op>:stage`, `<op>:commit`). It logs every point, and the first time a point matches `at` it
 * runs `action`: JavaScript with `fs` (node:fs) in scope, using absolute paths only (the helper's working folder is the
 * pinned folder). Lives in its own temp folder, outside any workspace.
 */
export function pinnedHook(at: RegExp, action: string): { readonly script: string; points: () => string[]; fired: () => string | null; cleanup: () => void } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-pinned-hook-")));
  const log = join(dir, "points.log"), fired = join(dir, "fired");
  const script = join(dir, "hook.mjs");
  writeFileSync(script, [
    'import * as fs from "node:fs";',
    "const point = process.argv[2];",
    `fs.appendFileSync(${JSON.stringify(log)}, point + "\\n");`,
    `if (new RegExp(${JSON.stringify(at.source)}).test(point) && !fs.existsSync(${JSON.stringify(fired)})) {`,
    `  fs.writeFileSync(${JSON.stringify(fired)}, point);`,
    `  ${action}`,
    "}"
  ].join("\n"));
  const read = (path: string): string | null => { try { return readFileSync(path, "utf8"); } catch { return null; } };
  return {
    script,
    points: () => (read(log) ?? "").split("\n").filter((line) => line !== ""),
    fired: () => read(fired),
    cleanup: () => rmSync(dir, { recursive: true, force: true })
  };
}

/** The action that swaps `folder` for a link to `outside`, keeping the real folder at `<folder>.real`. */
export const swapForLink = (folder: string, outside: string): string =>
  `fs.renameSync(${JSON.stringify(folder)}, ${JSON.stringify(`${folder}.real`)}); fs.symlinkSync(${JSON.stringify(outside)}, ${JSON.stringify(folder)});`;
