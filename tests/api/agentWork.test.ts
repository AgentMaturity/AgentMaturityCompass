import { openLedger } from "../../src/ledger/ledger.js";
import { today } from "../../src/evidence/workToday.js";
import { buildFleetInventory } from "../../src/fleet/inventory.js";
import { ensureDefaultFleetAgent } from "../../src/fleet/registry.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as stores from "../../src/a4/a4Store.js";
import { handleAgentWorkRoute } from "../../src/api/agentWorkRouter.js";
import { allEvents, removeWorkspace, runPlainStubSession, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

let ws: string;
beforeEach(() => { ws = stubWorkspace("day-"); }, 120_000);
afterEach(() => { vi.restoreAllMocks(); removeWorkspace(ws); });

async function read(suffix: string) {
  const url = "/api/v1/agents/default/" + suffix;
  let status = 0, body = "";
  const res = { writeHead(code: number) { status = code; }, end(text: string) { body = text; } } as unknown as ServerResponse;
  await handleAgentWorkRoute(url.split("?")[0]!, "GET", { url } as IncomingMessage, res, ws);
  return { status, ...(JSON.parse(body) as { data?: { marks: unknown[] } }) };
}

it("bounds by agent and time before counting records and excludes pre-release work", async () => {
  await runPlainStubSession(ws, "before");
  const since = Date.now();
  await runPlainStubSession(ws, "after");
  await runPlainStubSession(ws, "other", { agentId: "other" });
  const opens = allEvents(ws).filter(row => row.event_type === "session/open");
  const first = opens[1]!.ts;
  const to = opens[2]!.ts - 1;
  const day = await read("day?from=" + since + "&to=" + to);
  expect(day).toMatchObject({ status: 200, data: { first, count: day.data!.marks.length, complete: true } });
  expect(day.data!.marks[0]).toEqual({ ts: first, kind: "session/open" });
  expect((await read("day?from=20&to=10")).status).toBe(400);
  expect((await read("counts?since=release")).status).toBe(404);
  vi.spyOn(stores, "readA4Store").mockReturnValue({
    listProjects: () => [{ agent_id: "default", project_id: "p", deployed_release_id: "r", stage: "activate" }],
    snapshot: () => ({ head: { deployed_release_id: "r", stage: "activate" }, rows: { a4_deployments: [
      { release_id: "r", kind: "deploy", recorded_status: "succeeded", environment: "production", ts: since },
      { release_id: "r", kind: "deploy", recorded_status: "failed", environment: "production", ts: to }
    ] } })
  } as unknown as stores.A4Store);
  expect(await read("counts?since=release")).toMatchObject({ status: 200, data: {
    since, sessions: 1, actions: 0, asked: 0, refused: 0, unknownEnds: 0
  } });
}, 120_000);

it("keeps AMC notes out of the day, Today and last contact even with the same agent id", async () => {
  ensureDefaultFleetAgent(ws);
  const now = Date.now();
  const ledger = openLedger(ws);
  try {
    const records = [{ auditType: "AMC_STARTED" }, { auditType: "HOOK_SESSION_EVENT", contentTier: "SELF_REPORTED" },
      { kind: "amc.codex-post-tool-use/v1", codexObservationSchemaVersion: 1, contentTier: "SELF_REPORTED" },
      { auditType: "FLEET_AGENT_FROZEN" }, { auditType: "AMC_STARTED" }];
    for (const [i, meta] of records.entries()) {
      const sessionId = "contact-" + i;
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "watch", binarySha256: "0".repeat(64) });
      ledger.appendEvidence({ sessionId, ts: now - 5 + i, runtime: "unknown", eventType: "audit", payload: "{}", inline: true,
        meta: { agentId: "default", ...meta } });
      ledger.sealSession(sessionId);
    }
  } finally { ledger.close(); }
  expect(await read("day?from=" + (now - 2) + "&to=" + now)).toMatchObject({
    status: 200, data: { complete: true, first: null, last: null, count: 0, marks: [], strengths: [] } });
  expect(today(ws, now - 2, now).agents).toEqual([]);
  expect(await read("day?from=" + (now - 5) + "&to=" + now)).toMatchObject({
    status: 200, data: { complete: true, first: now - 4, last: now - 3, count: 2, marks: [{ kind: "action" }, { kind: "action" }], strengths: ["told"] } });
  expect(today(ws, now - 5, now).last.map(m => m.ts)).toEqual([now - 3, now - 4]);
  expect((await buildFleetInventory(ws, { light: true })).agents[0]?.lastSeenTs).toBe(now - 3);
});
