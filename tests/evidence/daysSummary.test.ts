import { expect, test, vi } from "vitest";
import { daysPage } from "../../src/evidence/daysPage.js";
import { daysBetween, daysSummary } from "../../src/evidence/daysSummary.js";
import { settingHistory } from "../../src/evidence/settingChanges.js";
import { changesInWords, ownerOf, settingNote } from "../../src/evidence/settingNote.js";
import { settingsAt } from "../../src/evidence/settingsAt.js";
import { appendOpsAuditEvent } from "../../src/ops/audit.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { at } from "../settings/home.js";
import { ownWorkspace } from "../settings/workspace.js";

ownWorkspace();
const roles = new Set(["AUDITOR"]);
const date = (when: number) => new Date(when).toLocaleDateString("sv-SE");
const note = { file: "old.yaml", through: "terminal", previousDigest: "before", ownerUserId: null,
  changes: [{ id: "old<name>", from: "low", to: "high", weaker: true }] };
function record(auditType: string, payload = {}) {
  return appendOpsAuditEvent({ workspace: at.project, auditType, payload }).eventId;
}

test("local days include midnight and stop at the moment of export", () => {
  const now = new Date(2026, 2, 2, 12).getTime();
  expect(daysBetween("2026-03-01", "2026-03-02", now)).toEqual({ since: new Date(2026, 2, 1).getTime(), until: now });
  expect(() => daysBetween("2026-02-29", "2026-03-02", now)).toThrow(/Write a day/);
  expect(() => daysBetween("tomorrow", "2026-03-02", now)).toThrow(/Write a day/);
  expect(() => daysBetween("2026-03-02", "2026-03-01", now)).toThrow(/after/);
  expect(() => daysBetween("2026-03-03", "2026-03-03", now)).toThrow(/not come/);
  expect(() => daysBetween("2025-01-01", "2026-03-02", now)).toThrow(/92 days/);
});

test("the offline page separates decisions, refusals and settings and hides private payloads", () => {
  pinWorkspaceMonitor(at.project);
  const from = date(Date.now());
  const decision = record("APPROVAL_REQUESTED", { message: "private-question" });
  const refusal = record("TOOL_DENIED");
  record("SETTINGS_CHANGED", note);
  const summary = daysSummary(at.project, from, date(Date.now()));
  expect(summary.decided.lines).toContainEqual(expect.objectContaining({ id: decision, fits: true }));
  expect(summary.refused.lines).toContainEqual(expect.objectContaining({ id: refusal, fits: true }));
  expect(summary.settings).toMatchObject([{ id: "old<name>", who: null, weaker: true }]);
  const html = daysPage(summary);
  expect(html).toContain("All fit.");
  expect(html).toContain("old&#60;name&#62;");
  expect(html).toContain("(less strict)");
  expect(html).not.toMatch(/private-question|<name>/);
  const changed = daysPage({ ...summary, settingsUnread: 1, refused: { lines: [{ ...summary.refused.lines[0]!, fits: false }], more: 3 } });
  expect(changed).toContain("Do not rely on it.");
  expect(changed).toContain("And 3 more.");
  expect(changed).toContain("1 note about a changed setting");
  expect(daysPage(daysSummary(at.project, "2001-01-01", "2001-01-02"))).toContain("No single record");
});

test("a cancelled write leaves no change and an unreadable note prevents guesses", () => {
  pinWorkspaceMonitor(at.project);
  record("SETTINGS_CHANGED", note);
  record("SETTINGS_NOT_CHANGED", { file: note.file, previousDigest: note.previousDigest });
  expect(settingHistory(at.project, roles)).toMatchObject({ changes: [], notes: [], unread: 0 });
  record("SETTINGS_CHANGED", { changes: [] });
  const then = settingsAt(at.project, date(Date.now()), roles);
  expect(then.unread).toBe(1);
  expect(then.settings.length).toBeGreaterThan(0);
  expect(then.settings.every(item => !item.known && item.value === null)).toBe(true);
  expect(() => settingsAt(at.project, "2000-01-01", roles)).toThrow(/no records/);
});

test("older settings keep their names and unknown owners stay unnamed", () => {
  const parsed = settingNote(JSON.stringify(note))!;
  expect(changesInWords(parsed)).toMatchObject([{ name: "old<name>", value: expect.stringContaining("less strict") }]);
  expect(ownerOf(at.project, parsed)).toBeNull();
  expect(ownerOf(at.project, { ...parsed, ownerUserId: "missing" })).toBeNull();
  expect(settingNote("{")).toBeNull();
});

test("full history commands start checks of recorded signatures and unrelated commands leave them alone", async () => {
  const { signaturesFor } = await import("../../src/ledger/signaturesAhead.js");
  const policy = await import("../../src/keys/algorithmPolicy.js");
  record("APPROVAL_REQUESTED");
  const check = vi.spyOn(policy, "verifyAhead");
  await signaturesFor("help", at.project);
  expect(check).not.toHaveBeenCalled();
  await signaturesFor("verify all", at.project);
  expect(check).toHaveBeenCalledWith(expect.any(Buffer), expect.stringContaining("PUBLIC KEY"), expect.any(Buffer));
});
