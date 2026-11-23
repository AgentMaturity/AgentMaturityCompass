// HP-22 test-only Node loader hook: `node --import <this file> dist/cli.js ...` swaps dist/managed/managedPaths.js for the
// stub module named by AMC_TEST_MANAGED_PATHS_STUB (written by tests/managedFloorCliE2e.test.ts). Production code has no
// such variable; only this file, loaded only by that test, reads it.
import { register } from "node:module";

const stub = process.env.AMC_TEST_MANAGED_PATHS_STUB;
if (!stub) throw new Error("pathsHook.mjs needs AMC_TEST_MANAGED_PATHS_STUB");
register("./pathsResolve.mjs", import.meta.url, { data: { stub } });
