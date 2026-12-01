import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, vi } from "vitest";

// Setup runs before each file imports product code. Assign directly so vi.unstubAllEnvs()
// restores these defaults, including after a test deliberately selects a different AMC_HOME.
const workspace = mkdtempSync(join(tmpdir(), "amc-vitest-guard-"));
const home = join(workspace, "home"), amcHome = join(workspace, "amc-home");
// AMC_HOME lies inside the guard workspace, and the control-checkpoint root defaults under AMC_HOME. A checkpoint root
// inside the workspace is refused (P0-57), which made implicit guard writes drop silently. Keep the root outside.
const checkpoints = mkdtempSync(join(tmpdir(), "amc-vitest-checkpoints-"));
for (const directory of [home, amcHome]) mkdirSync(directory, { mode: 0o700 });
const require = createRequire(import.meta.url);
const guardModule = require.resolve("./operatorHomeWriteGuard.cjs"), preload = join(workspace, "protect-operator.cjs");
const config = {
  protectedRoots: [process.env.HOME, process.env.USERPROFILE, process.env.AMC_HOME, process.env.AMC_CONTROL_CHECKPOINT_DIR],
  allowedRoots: [realpathSync(tmpdir()), ...(process.env.AMC_TEST_SCRATCH_DIR ? [realpathSync(process.env.AMC_TEST_SCRATCH_DIR)] : [])],
  receipt: join(workspace, "operator-home-write.log"),
};
// The preload carries no credentials. Its path and receipt are unique to this file's private workspace.
writeFileSync(preload, `module.exports = require(${JSON.stringify(guardModule)}).install(${JSON.stringify(config)}, __filename);\n`, { mode: 0o600 });
// Playwright finds its installed browsers under the home folder, which moves below; keep reading the caller's (read only).
const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === "darwin" ? join(homedir(), "Library", "Caches", "ms-playwright")
  : process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ms-playwright")
  : join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "ms-playwright"));
const guardEnv: NodeJS.ProcessEnv = {
  PLAYWRIGHT_BROWSERS_PATH: browsers,
  HOME: home, USERPROFILE: home, AMC_HOME: amcHome, AMC_CLAUDE_HOME: join(home, ".claude"),
  AMC_CONTROL_CHECKPOINT_DIR: checkpoints,
  AMC_GUARD_EVENTS_DB_PATH: join(workspace, ".amc", "guard_events.sqlite"),
  AMC_GUARD_RECEIPTS_WORKSPACE: workspace,
  AMC_VAULT_REMEMBER_FILE: join(workspace, "vault-credentials.json"),
  NODE_OPTIONS: [process.env.NODE_OPTIONS, "--require " + JSON.stringify(preload)].filter(Boolean).join(" "),
};
const previous = Object.fromEntries(Object.keys(guardEnv).map(key => [key, process.env[key]]));
function applyEnvironment(values: NodeJS.ProcessEnv): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
applyEnvironment(guardEnv);
const guard = require(preload) as { assertNoHomeWrite(): void; restore(): void };

// Closing real guard stores and removing owned fixtures can exceed the default hook budget under coverage.
afterAll(async () => {
  try {
    await new Promise<void>(done => setImmediate(done)); // Drain queued audit writers before restoring the caller's home.
    if (existsSync(join(workspace, ".amc"))) {
      const { closeGuardDb } = await vi.importActual<typeof import("../../src/enforce/evidenceEmitter.js")>("../../src/enforce/evidenceEmitter.js");
      const { closeSqlitePool } = await vi.importActual<typeof import("../../src/storage/sqlitePool.js")>("../../src/storage/sqlitePool.js");
      closeGuardDb();
      closeSqlitePool(`ledger:${resolve(workspace)}:${join(workspace, ".amc", "evidence.sqlite")}`);
    }
    guard.assertNoHomeWrite();
  } finally {
    try { for (const directory of [workspace, checkpoints]) rmSync(directory, { recursive: true, force: true }); }
    finally { guard.restore(); applyEnvironment(previous); }
  }
}, 120_000);
