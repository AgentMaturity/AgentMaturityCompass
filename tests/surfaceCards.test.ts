import * as rules from "../src/rules/listView.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { surfaces } from "../src/setup/chat-commands/surfaces.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { handleSurfacesRoute } from "../src/api/surfacesRouter.js";
import { fleetAgentsDir } from "../src/fleet/paths.js";
import { readFleet } from "../src/surfaces/read/fleet.js";
import { lookAt } from "../src/surfaces/read/look.js";
import { surfaceCards } from "../src/surfaces/surfaceCards.js";
import { SURFACES } from "../src/surfaces/card.js";
import { lookTool } from "../src/surfaces/lookTool.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { callRoute } from "./helpers/routeCall.js";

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

test("the look tool limits a request to its own agent and known cards", async () => {
  const tool = lookTool(join(workspace, "unset"), "default");
  const run = async (args: Record<string, string>, agentId = "default") => tool.body({ agentId, arguments: args } as ToolExecution);
  await expect(run({}, "another")).rejects.toThrow(/different agent/);
  expect(await run({ about: "wrong" })).toMatchObject({ ok: false, output: expect.stringContaining("score") });
  expect(await run({ about: "score" })).toMatchObject({ ok: true, output: expect.stringContaining("AMC is not set up") });
  expect((await run({})).output.split("AMC is not set up")).toHaveLength(10);
});

test("the card route returns the whole set, rejects unknown agents and rechecks sign-in", async () => {
  const send = (path: string, valid = true) => callRoute((p, m, req, res) =>
    handleSurfacesRoute(p, m, req, res, { workspace, revalidateAuthority: () => valid }), workspace, "GET", "/api/v1/surfaces" + path);
  expect((await send("")).json?.data.cards).toHaveLength(9);
  expect((await send("/score?agentId=absent")).status).toBe(404);
  expect((await send("/watch", false)).body).toBe("");
  expect((await send("/unknown")).status).toBe(400);
});

test("the score card links to the requested agent and refuses a similar name", async ({ onTestFinished }) => {
  const project = mkdtempSync(join(tmpdir(), "amc-agent-card-"));
  onTestFinished(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(fleetAgentsDir(project), "desk"), { recursive: true });
  const score = (agent: string) => callRoute((p, m, req, res) =>
    handleSurfacesRoute(p, m, req, res, { workspace: project }), project, "GET", "/api/v1/surfaces/score?agentId=" + agent);
  expect((await score("desk")).json?.data.card).toMatchObject({ agentId: "desk", page: "./agent?agent=desk" });
  expect((await score("desk2")).status).toBe(404);
});

describe("the rules of the current chat", () => {
  ownWorkspace();

  test.each([true, false])("the page and /enforce show the same permission when helpers are on (%s)", async enabled => {
    const project = at.project, agentId = "default";
    const current = rules.rulesView(project);
    vi.spyOn(rules, "rulesView").mockReturnValue({ ...current, rows: [
      { id: "read", title: "Read", on: true, sentence: "Yes, without a question", action: null },
      { id: "helpers", title: "Ask helpers", on: true, sentence: "Yes, without a question", action: null }
    ] });
    const path = "/api/v1/surfaces/enforce?helpers=" + (enabled ? "on" : "off");
    const result = await callRoute((p, m, req, res) => handleSurfacesRoute(p, m, req, res,
      { workspace: project, roles: new Set(["OWNER"]) }), project, "GET", path);
    const label = enabled ? "Without a question" : "Off in this chat";
    const value = enabled ? "Read, Ask helpers" : "Ask helpers";
    expect(result.json?.data.card).toMatchObject({
      facts: expect.arrayContaining([{ label, value }]),
      steps: expect.arrayContaining([expect.objectContaining({ page: "./agent-rules?agent=default#own" })])
    });
    const lines: string[] = [];
    const show = (text: string): void => { lines.push(text.trim().replace(/\s+/g, " ")); };
    const chat = { workspace: project, agentId, model: null, provider: "stub", say: show, log: show,
      switches: () => enabled ? [] : ["--no-delegate"], pick: () => Promise.resolve(null) };
    await surfaces.find(command => command.name === "enforce")!.run("", chat as unknown as ChatCommandView);
    expect(lines).toContain(`${label} ${value}`);
  });
});

test("Fleet lists the individual agents and Watch lists only chats of the chosen agent", async () => {
  const cards = await surfaceCards({ workspace, agentId: "desk", sees: "all" });
  expect(cards.find(card => card.surface === "fleet")!.steps[0]?.command).toBe("fleet status --inventory");
  const { readWatch } = await import("../src/surfaces/read/watch.js");
  const look = lookAt({ workspace, agentId: "desk", sees: "all" });
  expect(readWatch({ ...look, week: () => new Map() }).steps[1]?.command).toBe("sessions list --chats --agent desk");
});
