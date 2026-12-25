import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { socketIp } from "../studio/clientAddress.js";
import { ROUTER_SECRET_HEADER } from "../studio/routerSecret.js";
import { isNativeProtectedPath } from "../studio/nativeAdmission.js";

const STUDIO_BASE = "http://workspace.internal";

/** True when Studio's own parse of this cut path would read another path than the router checked, or would fail. */
export function readsAsAnotherPath(workspacePath: string): boolean {
  try {
    return new URL(workspacePath, STUDIO_BASE).pathname !== workspacePath;
  } catch {
    return true;
  }
}

/** Native callers must first pass the router's browser proof and current membership checks. */
export async function proxyStudioWorkspaceRequest(
  req: IncomingMessage,
  res: ServerResponse,
  runtime: { readonly host: string; readonly port: number; readonly routerSecret?: string },
  targetPath: string,
  // Absent (an older caller), the client is the socket peer and nothing is https: never the client's own claim.
  forwarded: { readonly clientIp: string; readonly trustedHttps: boolean } = { clientIp: socketIp(req.socket.remoteAddress), trustedHttps: false }
): Promise<void> {
  const method = (req.method ?? "GET").toUpperCase();
  const { origin, host, "x-amc-admin-token": _clientAdminToken, forwarded: _forwarded, ...clientHeaders } = req.headers;
  // LIVE-RUNTIME-20: the workspace API trusts one hop, this router, so the client's own forwarding headers never reach
  // it; the router states the client it computed and https only when it trusts that itself.
  const forwardHeaders = Object.fromEntries(Object.entries(clientHeaders).filter(([name]) => !name.startsWith("x-forwarded-")));
  forwardHeaders["x-forwarded-for"] = forwarded.clientIp;
  if (forwarded.trustedHttps) forwardHeaders["x-forwarded-proto"] = "https";
  if (runtime.routerSecret !== undefined) forwardHeaders[ROUTER_SECRET_HEADER] = runtime.routerSecret; // follow-up 11: replaces any client copy
  const targetPathname = new URL(targetPath, STUDIO_BASE).pathname;
  const nativeRequest = isNativeProtectedPath(targetPathname, method);
  let upstreamResponse: IncomingMessage | undefined;
  const fail = (): void => {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) { res.destroy(); return; }
    res.statusCode = 502;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: "workspace proxy failure" }));
  };
  const upstream = httpRequest({
    host: runtime.host,
    port: runtime.port,
    method,
    path: targetPath,
    headers: {
      ...forwardHeaders,
      // Preserve validated actual browser headers, never a caller-supplied proxy assertion.
      host: nativeRequest ? host : `${runtime.host}:${runtime.port}`,
      ...(nativeRequest && origin !== undefined ? { origin } : {})
    }
  }, upstreamRes => {
    upstreamResponse = upstreamRes;
    upstreamRes.on("error", fail);
    if (nativeRequest && res.destroyed) { upstreamRes.destroy(); return; }
    res.statusCode = upstreamRes.statusCode ?? 500;
    for (const [key, value] of Object.entries(upstreamRes.headers)) {
      if (value === undefined) continue;
      if (key.toLowerCase() === "service-worker-allowed" && targetPathname === "/console/assets/sw.js") {
        const originalPath = new URL(req.url ?? "/", "http://localhost").pathname;
        const suffix = "/assets/sw.js";
        res.setHeader(key, originalPath.endsWith(suffix) ? `${originalPath.slice(0, -suffix.length)}/` : value);
      } else res.setHeader(key, value);
    }
    upstreamRes.pipe(res);
  });
  if (nativeRequest) {
    const onClose = (): void => {
      if (!res.writableFinished) {
        upstream.destroy();
        upstreamResponse?.destroy();
      }
    };
    res.once("close", onClose);
    res.once("finish", () => res.removeListener("close", onClose));
  }
  upstream.on("error", fail);
  req.pipe(upstream);
}
