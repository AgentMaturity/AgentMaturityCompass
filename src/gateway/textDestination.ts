import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { verifyGatewayConfigSignature, resolveGatewayConfigEnv, type GatewayConfig } from "./config.js";

type Route = GatewayConfig["routes"][number];
type Destination = { prefix: string; origin: string; agentId?: string; digest: string };

export function selectRoute(pathname: string, config: GatewayConfig): Route | null {
  const sorted = [...config.routes].sort((a, b) => b.prefix.length - a.prefix.length);
  // Match a whole segment. The running gateway and the owner's review must agree on the destination.
  return sorted.find(route => pathname === route.prefix || pathname.startsWith(route.prefix.endsWith("/") ? route.prefix : `${route.prefix}/`)) ?? null;
}

/** Only the origin is suitable for display. Bind the full resolved base path and the signed route to the grant. */
export function textDestination(route: Route, resolved: GatewayConfig): Destination | null {
  const upstream = resolved.upstreams[route.upstream];
  if (!upstream || !["/openai", "/local", "/anthropic", "/gemini"].includes(route.prefix)) return null;
  try {
    const url = new URL(upstream.baseUrl);
    if (url.username || url.password || url.search || url.hash || secretRegions(url.origin).length) return null;
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return null;
    const digest = sha256Hex(canonicalize({ route, base: url.href, provider: upstream.providerId ?? null }));
    return { prefix: route.prefix, origin: url.origin, agentId: route.agentId, digest };
  } catch { return null; }
}

/** Read the exact bytes that passed signature verification. Never serialize config, secret names or URL paths to the page. */
export function textDestinations(workspace: string, exactPath?: string): Destination[] {
  let rows: Destination[] = [];
  const sig = verifyGatewayConfigSignature(workspace, undefined, verified => {
    const resolved = resolveGatewayConfigEnv(verified);
    const routes = exactPath ? [selectRoute(exactPath, resolved)] : resolved.routes;
    rows = routes.flatMap(route => {
      if (!route || selectRoute(route.prefix, resolved) !== route) return [];
      const info = textDestination(route, resolved);
      return info ? [info] : [];
    });
  });
  return sig.valid ? rows : [];
}
