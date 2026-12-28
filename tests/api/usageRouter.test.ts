import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as usage from "../../src/observability/usageReport.js";
import { handleUsageRoute } from "../../src/api/usageRouter.js";
import { removeWorkspace, runPlainStubSession, runStubSession, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

let ws: string;
beforeEach(() => { ws = stubWorkspace("cost-"); }, 120_000);
afterEach(() => { vi.restoreAllMocks(); removeWorkspace(ws); });

async function read(query = "") {
  let status = 0, body = "";
  const path = "/api/v1/usage";
  const res = { writeHead(code: number) { status = code; }, end(text: string) { body = text; } } as unknown as ServerResponse;
  await handleUsageRoute(path, "GET", { url: path + query } as IncomingMessage, res, ws);
  return { status, data: (JSON.parse(body) as { data: unknown }).data };
}

it("agrees with the CLI fold, leaves trials out and shares one verified read", async () => {
  await runPlainStubSession(ws, "one");
  await runStubSession(ws, "trial");
  const cli = usage.buildUsageReport({ workspace: ws, since: 0, until: Date.now(), by: "day" });
  const reads = vi.spyOn(usage, "readVerifiedNativeRows");
  const first = await read();
  expect(first).toMatchObject({ status: 200, data: {
    known: true, leftOut: 1, total: { requests: cli.totals.requests, unknownRequests: 0, usd: 0, estimate: false },
    company: [{ key: "stub", usd: 0 }], model: [{ key: "stub/amc-stub-1", usd: 0 }], agent: [{ key: "default", usd: 0 }],
    pairs: [{ agentId: "default", provider: "stub", requests: 1, usd: 0, unknownRequests: 0, estimate: false }], day: [{ key: cli.buckets[0]!.key, usd: 0 }]
  } });
  expect(await read()).toEqual(first);
  expect(reads).toHaveBeenCalledTimes(1);
}, 60_000);

it("withholds every number on broken evidence and rejects invalid windows", async () => {
  await runPlainStubSession(ws, "one");
  const db = new Database(join(ws, ".amc", "evidence.sqlite"));
  for (const name of ["protect_evidence_immutable", "no_update_evidence"]) db.exec("DROP TRIGGER IF EXISTS " + name);
  db.exec("UPDATE evidence_events SET writer_sig = 'broken' WHERE event_type='request/header'");
  db.close();
  expect(await read()).toEqual({ status: 200, data: { known: false, reason: "AMC could not check its records, so it gives no cost." } });
  expect((await read("?since=invalid")).status).toBe(400);
  expect((await read("?since=2026-01-01T00:00:00Z&until=2025-01-01T00:00:00Z")).status).toBe(400);
}, 60_000);
