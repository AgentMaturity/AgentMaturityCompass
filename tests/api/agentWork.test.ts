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
