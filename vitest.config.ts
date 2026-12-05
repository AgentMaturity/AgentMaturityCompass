import { defineConfig } from "vitest/config";
import { CiTestSequencer } from "./scripts/lib/ci-test-sequencer.js";

function testPattern(mode: string): string {
  if (mode === "supervisord") return "tests/qualification/*.supervisord.ts";
  if (mode === "trace-transition") return "tests/qualification/*.trace-transition.ts";
  return "tests/**/*.test.ts";
}

export default defineConfig(({ mode }) => ({
  test: {
    environment: "node",
    testTimeout: 30_000,
    // Setup hooks that initialise a workspace exceed Vitest's 10 s default on a loaded CI shard.
    hookTimeout: 30_000,
    include: [testPattern(mode)],
    globalSetup: ["tests/setup/repoWorkspaceGuard.global.ts"],
    setupFiles: ["tests/setup/vaultPassphrase.ts", "tests/setup/guardWorkspace.ts", "tests/setup/repoWorkspaceGuard.ts"],
    sequence: { sequencer: process.env.AMC_COVERAGE_SHARD === "1" ? CiTestSequencer : undefined },
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "json-summary"],
      include: ["src/**/*.ts", "packages/verifier/src/**/*.ts"],
      // Unanchored: without the last entry "src/**" also picks up vscode-extension/src, which the per-file check refuses.
      exclude: ["tests/**", "src/console/**", "src/dashboard/**", "vscode-extension/**"],
      /**
       * Enforced floor, set just below the measured baseline so a real
       * regression fails while normal fluctuation does not.
       *
       * These were all 0, so the gate could never fail and coverage was
       * collected but never enforced — the suite could lose whole subsystems
       * silently. Measured at the time of setting: lines 66.6, statements
       * 65.89, functions 76.26, branches 60.74.
       *
       * This is a ratchet: when coverage rises, raise the floor with it. The
       * 80% target in the engineering standards is the destination, not the
       * current state, and pretending otherwise is what left the gate at zero.
       */
      // CI shards (AMC_COVERAGE_SHARD=1) each hold a quarter of the coverage; build-test merges them and checks once.
      thresholds: process.env.AMC_COVERAGE_SHARD === "1" ? undefined : {
        lines: 65,
        functions: 75,
        branches: 59,
        statements: 64
      }
    }
  }
}));
