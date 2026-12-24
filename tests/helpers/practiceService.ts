import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** A practice service on this computer that wants a sign-in, as Notion or Linear do. Every request to it is counted. */
export const ACCESS = "synthetic-access-for-the-practice-service", REFRESH = "synthetic-refresh-for-the-practice-service";
export async function practiceService() {
  const seen: string[] = [];
  let origin = "", registers = true, more = false, broken = false, given = ["read_pages", "write_pages"];
  const wrong: Record<string, string> = {};
  const server: Server = createServer((request, response) => {
    void (async () => {
      let body = ""; for await (const chunk of request) body += String(chunk);
      const url = new URL(request.url ?? "/", origin), at = `${request.method} ${url.pathname}`; seen.push(at);
      const reply = (status: number, value?: unknown, headers: Record<string, string> = {}) => { response.writeHead(status, { connection: "close", ...(value === undefined ? {} : { "content-type": "application/json" }), ...headers }); response.end(value === undefined ? undefined : JSON.stringify(value)); };
      if (broken && at.startsWith("GET /.well-known")) return reply(500);
      if (at === "GET /prm") return reply(200, { resource: `${origin}/mcp`, authorization_servers: [`${origin}/issuer`] });
      if (at === "GET /.well-known/oauth-authorization-server/issuer") return reply(200, { issuer: `${origin}/issuer`, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`,
        ...(registers ? { registration_endpoint: `${origin}/register` } : {}), response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], authorization_response_iss_parameter_supported: true });
      if (at === "POST /register") return reply(201, { client_id: "practice-client" });
      if (at === "GET /authorize") {
        const back = new URL(url.searchParams.get("redirect_uri")!);
        back.searchParams.set("code", "synthetic-code"); back.searchParams.set("state", url.searchParams.get("state")!); back.searchParams.set("iss", `${origin}/issuer`);
        for (const [name, value] of Object.entries(wrong)) back.searchParams.set(name, value);
        if (wrong.error) back.searchParams.delete("code");
        given = [...new Set([...given, ...(url.searchParams.get("scope") ?? "").split(" ").filter(Boolean)])];
        return reply(302, undefined, { location: back.href });
      }
      if (at === "POST /token") return reply(200, { access_token: ACCESS, refresh_token: REFRESH, token_type: "Bearer", expires_in: 3600, scope: given.join(" ") });
      if (!at.startsWith("POST /mcp")) return reply(404);
      if (request.headers.authorization !== `Bearer ${ACCESS}`) return reply(401, undefined, { "www-authenticate": `Bearer resource_metadata="${origin}/prm", scope="read_pages"` });
      if (more && !given.includes("delete_pages")) return reply(403, undefined, { "www-authenticate": `Bearer error="insufficient_scope", scope="delete_pages"` });
      const rpc = JSON.parse(body) as { id?: number; method: string };
      return reply(200, { jsonrpc: "2.0", id: rpc.id, result: rpc.method === "server/discover"
        ? { resultType: "complete", supportedVersions: ["2026-07-28"], _meta: { "io.modelcontextprotocol/serverInfo": { name: "practice", version: "1" } } }
        : { resultType: "complete", tools: [{ name: "find_page", description: "Finds a page", inputSchema: { type: "object", properties: {}, additionalProperties: false } }] } });
    })();
  });
  await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { address: `${origin}/mcp`, seen, knowsOnlyItsOwn: () => { registers = false; }, wantsMore: () => { more = true; }, breaks: () => { broken = true; },
    /** What the way back carries instead: another state, or an error. */
    answersWith: (instead: Record<string, string>) => { for (const name of Object.keys(wrong)) delete wrong[name]; Object.assign(wrong, instead); }, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}
