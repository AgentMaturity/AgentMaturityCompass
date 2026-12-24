import { assertOwnerMode } from "../mode/mode.js";

export const assertBenchmarkExportOwnerMode = (workspace: string): void => assertOwnerMode(workspace, "benchmark export");
export const assertBenchCreateOwnerMode = (workspace: string): void => assertOwnerMode(workspace, "bench create");

