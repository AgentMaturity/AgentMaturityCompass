import type { IncomingMessage, ServerResponse } from "node:http";
import jcs from "canonicalize";
import { sha256Hex } from "../utils/hash.js";
import type { GatewayConfig } from "./config.js";

export const practiceHeader = "x-amc-practice-route";

/** A live listener may still hold a different route than the signed file on disk. Compare the
 * resolved destination and complete forward policy before issuing the lease or reading a prompt. */
export function practiceRoute(config: GatewayConfig, route: GatewayConfig["routes"][number]) {
  return sha256Hex(jcs(["amc.practice.gateway/v1", route, config.upstreams[route.upstream],
    config.redaction, config.streamPassthrough, config.lease])!);
}

/** The version probe never forwards a request. An accepted POST still takes the normal lease and policy path. */
export function practiceProbe(req: IncomingMessage, res: ServerResponse, signed: boolean, config: GatewayConfig,
  route: GatewayConfig["routes"][number], agentId: string, method: string, path: string, search: string): boolean {
  if (req.headers[practiceHeader] === undefined) return false;
  if (!signed || !route.openaiCompatible || config.streamPassthrough ||
      req.headers[practiceHeader] !== practiceRoute(config, route) || search || path !== "/v1/chat/completions" ||
      agentId !== (route.agentId ?? "default") || (method !== "GET" && method !== "POST")) {
    res.writeHead(409, { "cache-control": "no-store" }).end();
    return true;
  }
  if (method === "POST") return false;
  res.writeHead(204, { "cache-control": "no-store", "x-amc-practice-version": "1" }).end();
  return true;
}
