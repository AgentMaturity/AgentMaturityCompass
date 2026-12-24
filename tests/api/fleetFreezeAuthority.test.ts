/** A freeze through /api/v1/fleet: the sign-in is checked again before anything is written, and the live pages hear of it. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { expect, test, vi } from "vitest";
import { handleFleetRoute } from "../../src/api/fleetRouter.js";
import { bindRequestContext } from "../../src/api/requestContext.js";
import { activeFreezeStatus } from "../../src/drift/freezeEngine.js";
import { KeyProviderError } from "../../src/keys/provider.js";
import { freezeFixture } from "../helpers/freezePublicationFixture.js";

const LOADED_MS = 120_000;
const FLEET = "/api/v1/fleet";
const stop = { agentId: "default", reason: "unexpected refunds" };

const freeze = (workspace: string, body: unknown, current?: () => boolean, emitOrgEvent?: (type: string) => void) =>
  send(workspace, "/freeze", "POST", body, current, emitOrgEvent);
async function send(workspace: string, path: string, method: string, body?: unknown, current?: () => boolean, emitOrgEvent?: (type: string) => void) {
  const PATH = FLEET + path;
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url: PATH, headers: { "content-type": "application/json" } });
  const out = { status: 0, writes: 0, body: "" };
  const fake = { headersSent: false, setHeader() {}, writeHead(status: number) { out.status = status; out.writes++; fake.headersSent = true; return fake; },
    end(text?: string) { out.body = text ?? ""; } };
  const res = fake as unknown as ServerResponse;
  bindRequestContext(res, { requestId: "freeze-authority", method, path: PATH, startedAt: Date.now(), emitOrgEvent });
  expect(await handleFleetRoute(PATH, method, req as unknown as IncomingMessage, res, workspace, current, "ann")).toBe(true);
  return { ...out, json: JSON.parse(out.body) as { error?: string; code?: string; data?: { incidentId: string } } };
}

test("a sign-in that ended before the freeze leaves the agent running and answers once", async () => {
  const { workspace } = freezeFixture(), heard = vi.fn();
  // Ended before the first check, and ended between the first check and the signed file.
  for (const last of [0, 1]) {
    let asked = 0;
    const answer = await freeze(workspace, stop, () => asked++ < last, heard);
    expect(answer).toMatchObject({ status: 403, writes: 1, json: { error: expect.stringContaining("Current authority no longer permits") } });
    expect(asked).toBe(last + 1);
  }
  expect(activeFreezeStatus(workspace, "default").active).toBe(false);
  expect(heard).not.toHaveBeenCalled();
}, LOADED_MS);

test("a freeze that took hold is announced once, with the incident that is in force", async () => {
  const { workspace } = freezeFixture(), heard = vi.fn();
  const answer = await freeze(workspace, stop, () => true, heard);
  expect(answer.status, answer.body).toBe(201);
  expect(heard.mock.calls).toEqual([["FREEZE_APPLIED"]]);
  expect(activeFreezeStatus(workspace, "default").incidentIds).toEqual([answer.json.data!.incidentId]);
}, LOADED_MS);

test("a freeze needs the agent and a reason a person can read later", async () => {
  const { workspace } = freezeFixture();
  for (const body of [{}, { agentId: "default" }, { agentId: " ", reason: "x" }, { agentId: "default", reason: "  " }, { agentId: 7, reason: "x" }])
    expect(await freeze(workspace, body)).toMatchObject({ status: 400, json: { error: expect.stringContaining("agentId and reason are both needed") } });
  expect(await freeze(workspace, { ...stop, reason: "bad\u0000text" })).toMatchObject({ status: 400, json: { code: "FREEZE_REASON_REQUIRED" } });
  expect(activeFreezeStatus(workspace, "default").active).toBe(false);
}, LOADED_MS);

test("a signing key that is not available is named by its code, never by the words of the key store", async () => {
  const { workspace, provider } = freezeFixture();
  const failure = new KeyProviderError("KEY_PROVIDER_UNAVAILABLE", "aws-kms", "the store at /private/keys said no");
  vi.spyOn(provider, "sign").mockRejectedValue(failure);
  const answer = await freeze(workspace, stop);
  expect(answer).toMatchObject({ status: failure.status, json: { error: failure.code } });
  expect(answer.body).not.toContain("/private/keys");
  expect(activeFreezeStatus(workspace, "default").active).toBe(false);
}, LOADED_MS);

test("a question about an agent or a graph that is not there says so, and nothing is made from an empty request", async () => {
  const { workspace } = freezeFixture();
  const ask = (path: string, body?: unknown) => send(workspace, path, body === undefined ? "GET" : "POST", body);
  expect(await ask("/agents/nobody")).toMatchObject({ status: 404 });
  expect(await ask("/graph")).toMatchObject({ status: 200, json: { data: { graph: null, ref: null } } });
  expect(await ask("/graph", {})).toMatchObject({ status: 400, json: { error: "Required: graph" } });
  expect(await ask("/agents", { role: "helper" })).toMatchObject({ status: 400, json: { error: "agentId required" } });
  expect(await ask("/graph")).toMatchObject({ json: { data: { graph: null } } });
}, LOADED_MS);
