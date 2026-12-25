import type { GatewayConfig } from "../../src/gateway/config.js";

export function gatewayConfig(origin: string, port = 0): GatewayConfig {
  return { listen: { host: "127.0.0.1", port },
    redaction: { headerKeysDenylist: ["authorization", "x-api-key"], jsonPathsDenylist: [], textRegexDenylist: [] },
    upstreams: { openai: { baseUrl: origin, auth: { type: "none" }, allowLocalhost: true } },
    routes: [{ prefix: "/openai", upstream: "openai", stripPrefix: true, openaiCompatible: true }],
    streamPassthrough: false, proxy: { enabled: false, port: 3211, allowlistHosts: [], denyByDefault: true },
    lease: { allowQueryCarrier: false } };
}
