/** A signed-in person calls the routes for stops and reports, without a server around them. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { handleFleetRoute } from "../../src/api/fleetRouter.js";
import { handleIncidentRoute } from "../../src/api/incidentRouter.js";
import { handleKillSwitchRoute } from "../../src/api/runtimeRouter.js";

export const freezePath = "/api/v1/fleet/freeze";
export const killPath = "/api/v1/runtime/kill-switch";
export const reportPath = "/api/v1/incidents";

interface Answer { code?: string; error?: string; data: Record<string, string> }
export async function callStops(workspace: string, method: string, path: string, body: unknown, principal = "ann"): Promise<{ status: number; json: Answer }> {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  Object.assign(req, { method, url: path, headers: { "content-type": "application/json" } });
  const out = { status: 0, body: "" };
  const fake = { headersSent: false, writeHead(status: number) { out.status = status; fake.headersSent = true; return fake; }, end(text?: string) { out.body = text ?? ""; } };
  const res = fake as unknown as ServerResponse, route = path.split("?")[0]!;
  await (route.includes("/runtime/") ? handleKillSwitchRoute(route, method, req, res, workspace, principal)
    : route.includes("/incidents") ? handleIncidentRoute(route, method, req, res, workspace, principal, () => true)
      : handleFleetRoute(route, method, req, res, workspace, () => true, principal));
  return { status: out.status, json: JSON.parse(out.body) as Answer };
}
