import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { isLoopback } from "../standards/acs/acsGuardianHttp.js";
import { ipAllowedByCidrs, socketIp } from "./clientAddress.js";

export type OtlpIngress = "local" | "remote-traces" | "denied";
interface ProxySettings {
  trustedProxyCidrs?: readonly string[];
  trustedProxyHops?: number;
}

/** A proxy on this host is still a proxy, even if it omitted forwarding metadata. */
export function directLocalOtlp(req: IncomingMessage, settings: ProxySettings = {}): boolean {
  const peer = req.socket.remoteAddress;
  if (!isLoopback(peer) || ipAllowedByCidrs(socketIp(peer), settings.trustedProxyCidrs ?? [])) return false;
  return !Object.keys(req.headers).some(name =>
    name === "forwarded" || name === "x-real-ip" || name.startsWith("x-forwarded-"));
}

/** Called after Studio checked its client address allow list and, where applicable, its private router secret. */
export function otlpIngress(req: IncomingMessage, settings: ProxySettings & { routerSecret?: string },
  remoteTraces: boolean, trustForwarded: boolean, clientIp: string): OtlpIngress {
  if (!trustForwarded) return directLocalOtlp(req, settings) ? "local" : "denied";
  const forwarded = req.headers["x-forwarded-for"];
  if (!req.socket.remoteAddress || typeof forwarded !== "string" || req.headers.forwarded !== undefined) return "denied";
  // Only individually named proxies may attest TLS, even if other Studio routes trust a larger network.
  const proxies = (settings.trustedProxyCidrs ?? []).filter(cidr =>
    cidr === "::1" || cidr === "::1/128" || (cidr.endsWith("/32") && isIP(cidr.slice(0, -3)) === 4));
  if (!ipAllowedByCidrs(socketIp(req.socket.remoteAddress), proxies)) return "denied";
  const chain = forwarded.split(",").map(address => address.trim());
  const real = req.headers["x-real-ip"];
  // Require a complete chain with no client prefix. The outermost proxy must replace the client's headers.
  if (chain.length !== settings.trustedProxyHops || chain[0] !== clientIp || (real !== undefined && real !== clientIp) ||
      chain.some((ip, index) => !isIP(ip) || (index > 0 && !ipAllowedByCidrs(ip, proxies)))) {
    return "denied";
  }
  if (settings.routerSecret !== undefined) {
    // The host router separately checks directLocalOtlp before replacing the original forwarding headers.
    return isLoopback(req.socket.remoteAddress) && isLoopback(clientIp) ? "local" : "denied";
  }
  return remoteTraces && req.headers["x-forwarded-proto"] === "https" ? "remote-traces" : "denied";
}
