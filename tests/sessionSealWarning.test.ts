import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { SessionSealOrigins } from "../src/session/sessionSealBoundary.js";
import { warningType } from "./helpers/warningType.js";

it("emits the named session seal warning when its checkpoint state is unreadable", () => {
  const root = mkdtempSync(join(tmpdir(), "amc-seal-warning-"));
  const warnings = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  try {
    vi.stubEnv("AMC_HOME", root);
    mkdirSync(join(root, "state"));
    writeFileSync(join(root, "state", "high-water.json"), "invalid checkpoint");
    new SessionSealOrigins(root, "sqlite").started("unrecorded", 1);
    expect(warnings.mock.calls.map(warningType)).toContain("AmcSessionSealWarning");
  } finally {
    warnings.mockRestore();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
