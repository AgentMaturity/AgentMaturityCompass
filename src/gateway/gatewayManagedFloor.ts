/**
 * HP-22 review M4: the gateway's call sites for the organisation floor's `models.allow`, kept out of server.ts. Each
 * refusal writes its audit row through the caller's evidence writer and answers the client; nothing here applies with no
 * floor, or with a floor that sets no `models.allow`.
 */
import type { ServerResponse } from "node:http";
import { managedGatewayModelRefusal, managedModelsAllowActive, managedProxyHostRefusal } from "../managed/managedFloorMerge.js";
import { HOP_BY_HOP_HEADERS } from "../managed/managedGatewayRules.js";

type AppendAudit = (input: { eventType: "audit"; payload: string; meta: Record<string, unknown> }) => void;

/** A refusal still reaches the client when the same policy denies the audit write. */
export function recordGatewayRefusal(logger: Pick<Console, "error">, requestId: string, write: () => void): void {
  try { write(); }
  catch { logger.error(`gateway: could not record request refusal (request ${requestId})`); }
}

/** Review M4-3: a proxied host the floor refuses (model-provider hosts, or every host), audited; true when refused. */
export function proxyFloorRefused(append: AppendAudit, logger: Pick<Console, "error">, requestId: string, agentId: string, host: string): boolean {
  const refusal = managedProxyHostRefusal(host);
  if (refusal === null) return false;
  const row = { ...refusal.row, request_id: requestId, agentId, proxyMode: true };
  recordGatewayRefusal(logger, requestId, () => append({ eventType: "audit", payload: JSON.stringify(row), meta: { ...row, trustTier: "OBSERVED" } }));
  return true;
}

/**
 * HP-22 phase 2: the floor's models.allow on the provider, origin and body model a forwarded request is sent with. A
 * refusal is audited and answered 403; true when refused.
 */
export function forwardFloorRefused(append: AppendAudit, logger: Pick<Console, "error">, res: ServerResponse, input: {
  readonly providerId: string; readonly url: string; readonly body: Buffer; readonly headerNames: readonly string[];
  readonly method: string; readonly basePath: string; readonly rawRequestPath: string; readonly requestId: string; readonly agentId: string;
}): boolean {
  const refusal = managedGatewayModelRefusal(input.providerId, input.url, input.body, input.headerNames,
    { method: input.method, basePath: input.basePath, rawRequestPath: input.rawRequestPath });
  if (refusal === null) return false;
  const row = { ...refusal.row, request_id: input.requestId, agentId: input.agentId };
  recordGatewayRefusal(logger, input.requestId, () => append({ eventType: "audit", payload: JSON.stringify(row), meta: row }));
  res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: refusal.reason }));
  return true;
}

/** Review M4-4: under `models.allow` only listed headers are forwarded, so hop-by-hop headers are dropped. */
export function dropHopByHopUnderFloor(headers: Record<string, string>): void {
  if (managedModelsAllowActive()) for (const name of HOP_BY_HOP_HEADERS) delete headers[name];
}
