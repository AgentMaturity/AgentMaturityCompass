import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { getMode, setMode } from "../src/mode/mode.js";
import { closeProductDb } from "../src/product/productDb.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { lockVault, unlockVault } from "../src/vault/vault.js";
import { checkpointWorkspace, freshHome } from "./helpers/checkpointWorkspace.js";

/** Studio says in plain words why it does not do what was asked: the project runs for agents, or something is missing in the request. */
const LOADED_MS = 180_000, TOKEN = "owner-answers-fixture", PASSPHRASE = "owner-answers-passphrase";
const stops: Array<() => Promise<unknown>> = [], roots: string[] = [], locks: string[] = [];
afterEach(async () => {
  while (stops.length) await stops.pop()!();
  closeProductDb();
  for (const workspace of locks.splice(0)) lockVault(workspace);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function studio() {
  freshHome(roots);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", PASSPHRASE);
  vi.stubEnv("AMC_NOTARY_DIR", join(roots[0]!, "notary"));
  vi.stubEnv("AMC_PRODUCT_DB_PATH", join(roots[0]!, "queues.db"));
  const logged = vi.spyOn(console, "error").mockReturnValue(undefined), workspace = checkpointWorkspace(roots);
  locks.push(workspace);
  unlockVault(workspace, PASSPHRASE);
  const server = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: TOKEN });
  stops.push(server.close);
  const ask = async (method: string, path: string, body?: unknown) => {
    const answer = await fetch(`${server.url}${path}`, { method, signal: AbortSignal.timeout(60_000), body: body === undefined ? undefined : JSON.stringify(body),
      headers: { connection: "close", "content-type": "application/json", "x-amc-admin-token": TOKEN } });
    return { status: answer.status, body: await answer.json() as Record<string, unknown> };
  };
  return { workspace, ask, logged };
}

test("agent mode: every route that is for the owner answers 403 with the same words", async () => {
  const { workspace, ask } = await studio();
  setMode(workspace, "agent");
  for (const [path, body] of [["/agents/default/transform/plan", {}], ["/agents/default/transform/track", {}], ["/api/v1/gateway/init", {}],
    ["/api/v1/fleet/agents", { agentId: "billing" }], ["/api/v1/fleet/freeze", { agentId: "default", reason: "Wrong refunds" }]] as const) {
    expect(await ask("POST", path, body), path).toMatchObject({ status: 403, body: { code: "AGENT_MODE", error: "AMC is running for agents. Open it in owner mode." } });
  }
  expect(getMode(workspace)).toBe("agent");
}, LOADED_MS);

test("an ordinary mistake gets an answer that says what to do", async () => {
  const { ask, logged } = await studio();
  expect(await ask("POST", "/agents/default/transform/plan", {})).toEqual({ status: 409, body: { code: "RUN_FIRST",
    error: "No diagnostic run found for agent 'default'. Run 'amc run --agent default --window 14d' first." } });
  expect(await ask("POST", "/value/ingest/webhook", { v: 1, sourceId: "shop" })).toMatchObject({ status: 400, body: { code: "BAD_INPUT", error: expect.stringMatching(/^The body does not fit: scope\. It needs v \(1\), sourceId/) } });
  expect(await ask("POST", "/value/ingest/webhook", [])).toMatchObject({ status: 400 });
  expect(await ask("GET", "/api/v1/crypto/notary/pubkey")).toMatchObject({ status: 404, body: { code: "NOT_FOUND", error: "There is no notary key here yet. Make one with: amc notary init" } });
  for (const [method, step] of [["GET", "progress"], ["POST", "start"]] as const) {
    expect(await ask(method, `/api/v1/product/batch/nobody/${step}`), step).toMatchObject({ status: 404, body: { code: "NOT_FOUND", error: "There is no batch with this id." } });
  }
  // A mistake of the sender is no fault of the server in its log either.
  expect(logged.mock.calls.flat().join("\n")).not.toContain('"level":"error"');
}, LOADED_MS);
