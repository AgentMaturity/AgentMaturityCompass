import { expect, test, vi } from "vitest";
import { olderThanRule, withinRule } from "../../src/auth/signInTime.js";

const hour = 3_600_000;

test("the password lifetime uses the workspace ceiling and preserves shorter requests", () => {
  expect(withinRule(30 * hour, undefined)).toBe(8 * hour);
  expect(withinRule(30 * hour, { secondStep: true })).toBe(8 * hour);
  expect(withinRule(undefined, { hours: 24 })).toBe(8 * hour);
  expect(withinRule(30 * hour, { hours: 24 })).toBe(24 * hour);
  expect(withinRule(hour / 2, { hours: 1 })).toBe(hour / 2);
});

test("a password sign-in ends at the current deadline, including after a change of hours", () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(10 * hour);
  try {
    for (const authentication of ["password", "totp"] as const) {
      const session = { authentication, issuedTs: 9 * hour };
      expect(olderThanRule(session, { hours: 24 })).toBe(false);
      expect(olderThanRule(session, { hours: 1 })).toBe(true);
      expect(olderThanRule({ ...session, issuedTs: hour }, undefined)).toBe(true);
    }
    expect(olderThanRule({ authentication: "operator", issuedTs: hour }, { hours: 1 })).toBe(false);
  } finally { clock.mockRestore(); }
});

test("a window at the deadline stays retired when an owner later allows more time", async () => {
  const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { sessionsDir, endOlderSignIns } = await import("../../src/auth/sessionRecords.js");
  const workspace = mkdtempSync(join(tmpdir(), "amc-hours-"));
  const dir = sessionsDir(workspace), path = join(dir, "desk.json");
  mkdirSync(dir, { recursive: true });
  const now = Date.now(), clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    writeFileSync(path, JSON.stringify({ authSource: "LOCAL_USER", seenAs: { browser: "Browser", system: "desktop" },
      issuedTs: now - hour, expiresTs: now + hour, revoked: false }));
    endOlderSignIns(workspace, 1);
    endOlderSignIns(workspace, 24);
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ revoked: true, revokedTs: now });
  } finally { clock.mockRestore(); }
});
