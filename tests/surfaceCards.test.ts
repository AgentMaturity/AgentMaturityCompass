import { mkdtempSync, mkdirSync, readdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { handleSurfacesRoute } from "../src/api/surfacesRouter.js";
import { readFleet } from "../src/surfaces/read/fleet.js";
import { lookAt } from "../src/surfaces/read/look.js";
import { surfaceCards } from "../src/surfaces/surfaceCards.js";
import { SURFACES } from "../src/surfaces/card.js";

const workspace = mkdtempSync(join(tmpdir(), "amc-cards-"));

mkdirSync(join(workspace, ".amc"));

test("all nine cards leave the folder as they found it", async () => {
  const read = () => surfaceCards({ workspace, agentId: "default", sees: "counts" });
  const [first, second] = await Promise.all([read(), read()]);
  expect(first.map(card => card.surface)).toEqual(SURFACES);
  expect(second).toEqual(first);
  expect(readdirSync(workspace, { recursive: true })).toEqual([".amc"]);
});

test("Fleet gives counts to an AI even when no project list is available", () => {
  const look = { ...lookAt({ workspace, agentId: "default", sees: "counts" }), agents: () => ["default"],
    week: () => null, projects: () => null, stopped: () => true, waiting: () => 1 };
  expect(readFleet(look).facts.slice(1, 4).map(row => row.value)).toEqual(["0", "1", "1"]);
  expect(readFleet({ ...look, sees: "all" }).facts[2]?.value).toBe("Default Agent");
});

async function get(query: string, role = "OWNER") {
  const path = "/api/v1/surfaces/fleet", writeHead = vi.fn(), end = vi.fn();
  await handleSurfacesRoute(path, "GET", { url: path + query } as IncomingMessage,
    { writeHead, end, setHeader: vi.fn() } as unknown as ServerResponse, { workspace, roles: new Set([role]) });
  return { status: writeHead.mock.calls[0]![0], reply: JSON.parse(end.mock.calls[0]![0]) };
}

test("people can ask for the AI view and each parameter has one meaning", async () => {
  for (const role of ["OWNER", "AUDITOR", "VIEWER", "OPERATOR"]) {
    const { status, reply } = await get("?view=counts", role);
    expect(status).toBe(200);
    expect(reply.data.card.facts[1].value).toBe("0");
    expect((await get("", role)).reply.data.card.facts[1].value).toBe(["OWNER", "AUDITOR"].includes(role) ? "Nobody" : "0");
  }
});

test("ambiguous or empty card parameters are refused", async () => {
  for (const query of ["?agentId=default&agentId=default", "?view=counts&view=counts", "?view=all", "?agentId="])
    expect((await get(query)).status, query).toBe(400);
});
