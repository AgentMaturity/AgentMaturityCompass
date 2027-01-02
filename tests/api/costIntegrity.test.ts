import { ensureDefaultFleetAgent } from "../../src/fleet/registry.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { handleUsageRoute } from "../../src/api/usageRouter.js";
import { buildFleetInventory } from "../../src/fleet/inventory.js";
import { quietStatus } from "../../src/fleet/quiet.js";
import { storeKey } from "../../src/evidence/sessionAudit.js";
import { workMarks } from "../../src/evidence/workMarks.js";
import * as usage from "../../src/observability/usageReport.js";
import type { EvidenceEvent } from "../../src/types.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

afterEach(() => { vi.restoreAllMocks(); });

async function read(workspace: string, query = "") {
  let body = "";
  const path = "/api/v1/usage";
  const res = { writeHead() {}, end(text: string) { body = text; } } as unknown as ServerResponse;
  await handleUsageRoute(path, "GET", { url: path + query } as IncomingMessage, res, workspace);
  return JSON.parse(body).data as unknown;
}

function event(event_type: string, ts: number, meta: Record<string, unknown> = {}): EvidenceEvent {
  return { session_id: "chat", id: event_type, runtime: "amc", event_type, ts, meta_json: JSON.stringify(meta) } as EvidenceEvent;
}

it("updates a moving cutoff when a future header becomes current, including at month rollover", async () => {
  const ws = mkdtempSync(join(tmpdir(), "cutoff-"));
  const midnight = new Date(2026, 11, 31).getTime();
  const clock = vi.spyOn(Date, "now").mockReturnValue(midnight - 1);
  vi.spyOn(usage, "readVerifiedNativeRows").mockReturnValue({ verification: "signed-rows (unanchored)",
    rows: [event("session/open", midnight - 1000, { agentId: "one" }), event("request/header", midnight)] });
  expect(await read(ws)).toMatchObject({ total: { requests: 0 } });
  clock.mockReturnValue(midnight + 61_000);
  expect(await read(ws)).toMatchObject({ day: [{ key: "2026-12-31", requests: 1 }] });
  clock.mockReturnValue(new Date(2027, 0, 1).getTime());
  expect(await read(ws)).toMatchObject({ day: [], total: { requests: 0 } });
});

it("withholds totals for missing ownership or contradictory settlements", async () => {
  const ws = mkdtempSync(join(tmpdir(), "incomplete-"));
  const rows = [event("request/header", Date.now())];
  vi.spyOn(usage, "readVerifiedNativeRows").mockReturnValue({ verification: "signed-rows (unanchored)", rows });
  expect(await read(ws)).toMatchObject({ known: false });
  rows.unshift(event("session/open", 1, { agentId: "one" }));
  for (const type of ["request/response", "request/failure"]) rows.push(event(type, Date.now(), { headerEventId: "request/header" }));
  expect(await read(ws)).toMatchObject({ known: false });
});

it("does not substitute an empty ledger for missing records", async () => {
  const ws = stubWorkspace("missing-cost-");
  try {
    const file = join(ws, ".amc", "evidence.sqlite");
    expect(await read(ws)).toMatchObject({ known: true });
    renameSync(file, file + ".saved");
    expect(await read(ws)).toMatchObject({ known: false });
  } finally { removeWorkspace(ws); }
}, 120_000);

it("refreshes history when only the lifecycle file changes and refuses an unreadable store marker", async () => {
  const ws = stubWorkspace("marker-");
  ensureDefaultFleetAgent(ws);
  try {
    const before = storeKey(ws);
    const file = join(ws, ".amc", "jsonl", "sessions.jsonl");
    mkdirSync(join(ws, ".amc", "jsonl"), { recursive: true });
    writeFileSync(file, "{");
    expect.soft(storeKey(ws)).not.toBe(before);
    writeFileSync(join(ws, ".amc", "session-store.json"), "{");
    expect.soft(await read(ws)).toMatchObject({ known: false });
    expect.soft(await buildFleetInventory(ws, { light: true })).toMatchObject({ lastSeenKnown: false, agents: [{ limit: null }] });
  } finally { removeWorkspace(ws); }
}, 120_000);

it("treats a dangling interval link as unreadable", () => {
  const ws = mkdtempSync(join(tmpdir(), "quiet-link-"));
  mkdirSync(join(ws, ".amc"));
  symlinkSync("missing", join(ws, ".amc", "quiet-one.json"));
  expect(quietStatus(ws, "one", 1, 2)).toEqual({ quietKnown: false, quiet: null });
});

it("scopes repeated call IDs to their own turn and step", () => {
  const marks = workMarks([
    event("approval/request", 1, { turn: 1, step: 1, toolCallId: "a", actionClass: "WRITE_LOW" }),
    event("tool/result", 2, { turn: 1, step: 1, toolCallId: "a", outcome: "OK" }),
    event("tool/result", 3, { turn: 2, step: 1, toolCallId: "a", outcome: "OK" })
  ], new Map([["chat", { agentId: "one", trial: false }]]));
  expect(marks.filter(row => row.change).map(row => row.ts)).toEqual([2]);
});

it("keeps trial work, refusals and simulated calls separate from actual changes", () => {
  const step = { turn: 1, step: 1, toolCallId: "c" };
  const rows = [
    event("approval/request", 1, { ...step, actionClass: "WRITE_LOW" }),
    event("audit", 2, { auditType: "TOOL_CALL_ALLOWED", callId: "c", parentToken: null,
      effectiveMode: "SIMULATE", ownerStep: { turn: 1, step: 1 } }),
    event("tool/result", 3, { ...step, outcome: "OK" }),
    event("tool/result", 4, { ...step, step: 2, denied: true })
  ];
  const marks = (trial: boolean) => workMarks(rows, new Map([["chat", { agentId: "one", trial }]]));
  expect(marks(true)).toEqual([]);
  expect(marks(false).map(m => [!!m.asked, !!m.change, !!m.refused])).toEqual([
    [true, false, false], [false, false, false], [false, false, false], [false, false, true]
  ]);
});
