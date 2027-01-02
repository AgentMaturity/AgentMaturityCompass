/**
 * Finds dist/amc-program.cjs, AMC's program packed into one file by scripts/pack-program.mjs, for the files that a person
 * or another program starts: dist/amc.js, dist/adapters/hookForwarder.js and dist/adapters/codex/codexObserveForwarder.js,
 * and for the one that AMC itself starts beside the work on a copy: dist/ops/backup/copyWorkerStart.js.
 * It holds the same code as the other files of dist, and each part loads when it is first used. Answers null where the
 * packed file is not used: a Node before 22.15 (it needs `require` for ES modules), and a folder with AMC's sources in
 * which a part of dist was compiled later.
 *
 * Node's compile cache (V8 bytecode, keyed by each file's own source) stays inside the package (node_modules/.cache)
 * rather than in a shared temporary folder another account could write to.
 */
import * as nodeModule from "node:module";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface PackedProgram {
  /** Says which file a package name means, by the rules for `import`. */
  readonly resolveWith: (resolve: (name: string) => string) => void;
  /** Runs dist/cli.js. */
  readonly cli: () => void;
  /** Loads dist/adapters/hookForward.js. */
  readonly hookForward: () => typeof import("./adapters/hookForward.js");
  /** Loads dist/adapters/codex/codexForward.js. */
  readonly codexForward: () => typeof import("./adapters/codex/codexForward.js");
  /** Loads dist/ops/backup/copyWorker.js. */
  readonly copyWorker: () => typeof import("./ops/backup/copyWorker.js");
}

/** In a folder with sources one file can be compiled alone. An installed AMC changes only as a whole, so nobody asks there. */
function newerPartIn(folder: string, packedAt: number): boolean {
  return readdirSync(folder, { withFileTypes: true }).some(entry => {
    const path = join(folder, entry.name);
    // The page files are never packed.
    return entry.isDirectory() ? entry.name !== "console" && newerPartIn(path, packedAt)
      : /\.js(?:on)?$/.test(entry.name) && statSync(path).mtimeMs > packedAt;
  });
}

export function packedProgram(): PackedProgram | null {
  // Node 20 has neither API; Node 22 and later have both.
  const { enableCompileCache, registerHooks } = nodeModule as Partial<typeof nodeModule>;
  enableCompileCache?.(fileURLToPath(new URL("../node_modules/.cache/amc-compile-cache", import.meta.url)));
  const packed = fileURLToPath(new URL("./amc-program.cjs", import.meta.url));
  if (registerHooks === undefined || !existsSync(packed)) return null;
  if (existsSync(new URL("../src/cli.ts", import.meta.url)) && newerPartIn(fileURLToPath(new URL("./", import.meta.url)), statSync(packed).mtimeMs)) return null;
  const program = nodeModule.createRequire(import.meta.url)(packed) as PackedProgram;
  program.resolveWith(name => import.meta.resolve(name));
  return program;
}
