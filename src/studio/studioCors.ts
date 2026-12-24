import type { IncomingMessage, ServerResponse } from "node:http";

import { requestUsesHttps } from "./clientAddress.js";
import { PASS_HEADER, passMayRead, passNamesPage } from "./programPass.js";

interface StudioCorsOptions {
  readonly workspace?: string;
  readonly host: string;
  readonly port: number;
  readonly corsAllowedOrigins?: readonly string[];
}

/**
 * A web page that only a pass names, and nobody else: it may ask first (OPTIONS) and then read with the pass. It never
 * comes with the sign-in of a person, and nothing that changes something is answered. The pass itself is judged at the door.
 */
function programPage(req: IncomingMessage, workspace: string, origin: string, path: string): "asks" | "reads" | null {
  const asks = req.method === "OPTIONS", method = asks ? req.headers["access-control-request-method"] : req.method;
  const shows = asks ? req.headers["access-control-request-headers"]?.trim().toLowerCase() === PASS_HEADER : req.headers[PASS_HEADER] !== undefined;
  if (!shows || req.headers.cookie !== undefined || method === undefined || !passMayRead(method, path) || !passNamesPage(workspace, origin)) return null;
  return asks ? "asks" : "reads";
}

/** Existing Studio CORS transport behavior; native spending has a separate stricter admission gate. */
export function allowStudioCors(req: IncomingMessage, res: ServerResponse, options: StudioCorsOptions, trustForwarded = false): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) {
    return true;
  }
  const allowed = new Set([`http://${options.host}:${options.port}`, ...(options.corsAllowedOrigins ?? [])]);
  let hostMatches = false;
  try {
    const originUrl = new URL(origin);
    hostMatches = originUrl.host === (req.headers.host ?? "");
  } catch {
    hostMatches = false;
  }
  const path = new URL(req.url ?? "/", "http://studio.invalid").pathname;
  const connectionRead = req.method === "GET" && (path === "/leases" || path === "/api/v1/watch/hooks");
  const expected = (requestUsesHttps(req, trustForwarded) ? "https://" : "http://") + req.headers.host;
  if (connectionRead ? origin !== expected : !hostMatches && !allowed.has(origin)) {
    const page = options.workspace === undefined ? null : programPage(req, options.workspace, origin, path);
    if (page !== null) {
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Origin", origin);
      if (page === "reads") return true;
      res.setHeader("Access-Control-Allow-Headers", PASS_HEADER);
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD");
      res.statusCode = 204;
      res.end();
      return false;
    }
    res.statusCode = 403;
    res.end("CORS origin denied");
    return false;
  }
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Headers", "content-type, x-amc-admin-token, x-amc-agent-token, authorization, x-amc-lease");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  if ((req.method ?? "GET").toUpperCase() === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return false;
  }
  return true;
}
