/** After the usual clean-up, rows stand in a signed archive and most of them still have their words. Every reader takes them. */
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { createMonitoringReport } from "../src/lifecycle/monitoringReport.js";
import { openUpdateEvidence } from "../src/lifecycle/updateEvidenceReader.js";
import { listRetentionSegments } from "../src/ops/retention/retentionArchive.js";
import { runRetention } from "../src/ops/retention/retentionEngine.js";
import { prepareForkConversation } from "../src/session/forkConversation.js";
import { loadSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { searchSessionSubjects } from "../src/session/sessionSubjectSearch.js";
import { createNativeInteractiveBookmark, navigateNativeInteractiveBookmark } from "../src/setup/nativeInteractiveBookmarks.js";
import { at, ownFolder, terminalChat } from "./helpers/keptChats.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

const DAY = 86_400_000, begun = Date.now();
ownFolder(() => begun - 60 * DAY);
afterEach(() => { vi.unstubAllGlobals(); });

/** One chat whose words the clean-up deleted, one that is only archived, and one of today. */
function cleanedFolder(): { old: string; archived: string; young: string } {
  pinWorkspaceMonitor(at.folder);
  const old = terminalChat(["The oldest garden"], { at: begun - 40 * DAY, closed: true });
  const archived = terminalChat(["The tomatoes of last week"], { at: begun - 10 * DAY, closed: true });
  const young = terminalChat(["The basil of today"], { closed: true });
  expect(runRetention({ workspace: at.folder, dryRun: false })).toMatchObject({ archivedEventCount: expect.any(Number), prunedEventCount: expect.any(Number) });
  const ledger = openLedger(at.folder, { readonly: true });
  try {
    const state = (id: string) => ledger.db.prepare("SELECT max(archived) AS archived, max(payload_pruned) AS pruned FROM evidence_events WHERE session_id = ?").get(id);
    expect([old, archived, young].map(state)).toEqual([{ archived: 1, pruned: 1 }, { archived: 1, pruned: 0 }, { archived: 0, pruned: 0 }]);
  } finally { ledger.close(); }
  return { old, archived, young };
}
const damageArchive = (): void => {
  const { sigPath } = listRetentionSegments(at.folder)[0]!, sig = JSON.parse(readFileSync(sigPath, "utf8")) as { signature: string };
  writeFileSync(sigPath, JSON.stringify({ ...sig, signature: Buffer.alloc(64, 3).toString("base64") }));
};

it("signs bookmarks and copies chats, and refuses them again when the archive does not verify", async () => {
  const { archived, young } = cleanedFolder();
  await createNativeInteractiveBookmark(at.folder, { name: "last week", sessionId: archived });
  await createNativeInteractiveBookmark(at.folder, { name: "today", sessionId: young });
  expect(navigateNativeInteractiveBookmark(at.folder, "last week").events.map(row => row.event_type)).toContain("user/message");
  expect(() => prepareForkConversation(at.folder, loadSessionEventHistory({ workspace: at.folder, sessionId: archived }).events)).not.toThrow();
  expect(await verifyLedgerIntegrity(at.folder)).toMatchObject({ ok: true });
  damageArchive();
  expect(() => navigateNativeInteractiveBookmark(at.folder, "today")).toThrow("TAMPERED");
});

it("finds words for a privacy request, and names only the rows whose words are gone", () => {
  const { archived } = cleanedFolder();
  vi.stubGlobal("process", Object.create(process, { stdin: { value: { isTTY: true } } })); // a person at a terminal
  const found = searchSessionSubjects(at.folder, ["tomatoes"]);
  expect(found.hits.map(hit => hit.sessionId)).toEqual([archived]);
  expect(found.contentOmissions.find(({ code }) => code === "archived-or-pruned")?.count).toBeGreaterThan(0);
});

it("reads an archived chat before an update and for a report, and not one whose words are gone", async () => {
  const { old, archived, young } = cleanedFolder();
  const reader = openUpdateEvidence(at.folder);
  try {
    expect(reader.verifySession(archived)?.rows.length).toBeGreaterThan(0);
    expect(() => reader.verifySession(old)).toThrow("needs a retention proof");
  } finally { reader.close(); }
  const { report } = await createMonitoringReport({ workspace: at.folder, agentId: "default", since: begun - 50 * DAY, until: Date.now() + DAY });
  expect(report.sessions.records.map(row => row.sessionId).sort()).toEqual([archived, young].sort());
  damageArchive();
  const again = openUpdateEvidence(at.folder);
  try { expect(() => again.verifySession(archived)).toThrow("needs a retention proof"); } finally { again.close(); }
});
