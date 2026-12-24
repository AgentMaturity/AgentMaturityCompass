import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { nativeMcpSignIns } from "../src/setup/nativeMcpConfig.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { answerAtTerminal } from "./helpers/terminalAnswers.js";

/** A practice service on this computer that wants a sign-in, as Notion or Linear do. Every request to it is counted. */
const ACCESS = "synthetic-access-for-the-practice-service", REFRESH = "synthetic-refresh-for-the-practice-service";
async function practiceService() {
  const seen: string[] = [];
  let origin = "", registers = true;
  const server: Server = createServer((request, response) => {
    void (async () => {
      let body = ""; for await (const chunk of request) body += String(chunk);
      const url = new URL(request.url ?? "/", origin), at = `${request.method} ${url.pathname}`; seen.push(at);
      const reply = (status: number, value?: unknown, headers: Record<string, string> = {}) => { response.writeHead(status, { connection: "close", ...(value === undefined ? {} : { "content-type": "application/json" }), ...headers }); response.end(value === undefined ? undefined : JSON.stringify(value)); };
      if (at === "GET /prm") return reply(200, { resource: `${origin}/mcp`, authorization_servers: [`${origin}/issuer`] });
      if (at === "GET /.well-known/oauth-authorization-server/issuer") return reply(200, { issuer: `${origin}/issuer`, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`,
        ...(registers ? { registration_endpoint: `${origin}/register` } : {}), response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], authorization_response_iss_parameter_supported: true });
      if (at === "POST /register") return reply(201, { client_id: "practice-client" });
      if (at === "GET /authorize") {
        const back = new URL(url.searchParams.get("redirect_uri")!);
        back.searchParams.set("code", "synthetic-code"); back.searchParams.set("state", url.searchParams.get("state")!); back.searchParams.set("iss", `${origin}/issuer`);
        return reply(302, undefined, { location: back.href });
      }
      if (at === "POST /token") return reply(200, { access_token: ACCESS, refresh_token: REFRESH, token_type: "Bearer", expires_in: 3600, scope: "read_pages write_pages" });
      if (!at.startsWith("POST /mcp")) return reply(404);
      if (request.headers.authorization !== `Bearer ${ACCESS}`) return reply(401, undefined, { "www-authenticate": `Bearer resource_metadata="${origin}/prm", scope="read_pages"` });
      const rpc = JSON.parse(body) as { id?: number; method: string };
      return reply(200, { jsonrpc: "2.0", id: rpc.id, result: rpc.method === "server/discover"
        ? { resultType: "complete", supportedVersions: ["2026-07-28"], _meta: { "io.modelcontextprotocol/serverInfo": { name: "practice", version: "1" } } }
        : { resultType: "complete", tools: [{ name: "find_page", description: "Finds a page", inputSchema: { type: "object", properties: {}, additionalProperties: false } }] } });
    })();
  });
  await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { address: `${origin}/mcp`, seen, knowsOnlyItsOwn: () => { registers = false; }, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}

let f: ReturnType<typeof mcpFolders>, service: Awaited<ReturnType<typeof practiceService>>;
beforeEach(async () => { f = mcpFolders(); service = await practiceService(); });
afterEach(async () => { f.end(); await service.close(); });

/** The person opens the address that AMC shows, and the service sends them back to this computer. */
function browser(): void {
  const say = f.said.getMockImplementation()!;
  f.said.mockImplementation((...words: unknown[]) => {
    say(...words);
    const address = /^http:\/\/127\.0\.0\.1:\d+\/authorize\S*$/m.exec(words.join(" "))?.[0];
    if (address) void fetch(address).then(answer => answer.text());
  });
}
const signIns = (folder: string) => nativeMcpSignIns({ workspace: folder }).resourcesFor(new URL(service.address));

it("signs in on the way when a service asks for it, and out again without calling anybody", async () => {
  const folder = f.folder("a"), person = answerAtTerminal(["yes", "yes"]); browser();
  const added = await f.amc(folder, "add", "pages", service.address);
  expect(added.code, added.err).toBe(0);
  expect(person.said()).toContain("pages wants to know which program asks. AMC sends its name and this computer's return address, and nothing about you. Type yes to allow it: ");
  expect(added.out).toContain("You are signed in to pages.");
  expect(added.out).toContain("find_page");
  const path = join(f.home, "mcp", "pages.json"), saved = readFileSync(path, "utf8");
  expect(JSON.parse(saved).server.auth).toEqual({ kind: "oauth2", allowDynamicRegistration: true });
  expect(await signIns(folder)).toEqual([service.address]);

  expect((await f.amc(folder, "test", "pages")).out).toMatch(/^pages works · 1 tool · \d+\.\d s$/);
  // A second folder asks for the tools once more, and uses the same sign-in.
  const second = f.folder("b"); answerAtTerminal(["yes"]);
  const before = service.seen.length, looked = await f.amc(second, "review", "pages");
  expect(looked.code, looked.err).toBe(0);
  expect(service.seen.slice(before)).not.toContain("GET /authorize");
  expect(readFileSync(path, "utf8")).toBe(saved);

  // Another program at the same service loses the sign-in too, so AMC names it first.
  answerAtTerminal(["yes"]);
  expect((await f.amc(folder, "add", "pages-too", service.address, "--client-id", "practice-client")).code).toBe(0);
  const calls = service.seen.length, out = await f.amc(folder, "logout", "pages");
  expect(out.out).toContain("pages-too uses the same sign-in, so it ends there too.");
  expect(out.out).toContain("You are signed out of pages on this computer.");
  expect(service.seen).toHaveLength(calls);
  expect(await signIns(folder)).toEqual([]);
  expect((await f.amc(folder, "logout", "pages")).out).toBe("You are not signed in to pages.");

  const tested = await f.amc(folder, "test", "pages");
  expect(tested.code).toBe(1);
  expect(tested.out).toBe("pages wants a sign-in: amc mcp login pages");
  answerAtTerminal([]);
  const again = await f.amc(folder, "login", "pages");
  expect(again.code, again.err).toBe(0);
  expect(again.out).toContain("Its tools are the ones you allowed.");

  const { rows, text } = f.rows(folder), host = new URL(service.address).host;
  expect(rows.filter(row => String(row.status).startsWith("signed-")).map(({ serverId, status, reason }) => [serverId, status, reason])).toEqual([
    ["pages", "signed-in", `${host}, rights: read_pages write_pages`], ["pages", "signed-out", `${host}, rights: read_pages write_pages`],
    ["pages", "signed-in", `${host}, rights: read_pages write_pages`]]);
  for (const secret of [ACCESS, REFRESH, "synthetic-code"]) for (const place of [text, saved, added.out, added.err, again.out]) expect(place).not.toContain(secret);
}, 240_000);

it("tells a service nothing about AMC when nobody says yes to that", async () => {
  const folder = f.folder("a"); browser();
  answerAtTerminal(["no"]);
  const no = await f.amc(folder, "add", "pages", service.address);
  expect(no.code).toBe(1);
  expect(no.err).toContain("AMC did not register with this service, so there is no sign-in.");
  // Without a person there is no question, and so no registration either, also when --yes allows the tools.
  answerAtTerminal([]); Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
  const alone = await f.amc(folder, "add", "pages", service.address, "--yes");
  expect(alone.code).toBe(1);
  expect(alone.err).toContain("pages wants a sign-in, and that needs a person at a terminal.");
  expect(service.seen).not.toContain("POST /register");
  expect(service.seen).not.toContain("GET /authorize");
  expect(existsSync(join(f.home, "mcp", "pages.json"))).toBe(false);
}, 120_000);

it("asks for a client ID when the service signs in only programs that it knows, and takes one", async () => {
  const folder = f.folder("a"); browser(); service.knowsOnlyItsOwn();
  answerAtTerminal([]);
  const refused = await f.amc(folder, "add", "pages", service.address);
  expect(refused.err).toContain("ask the service for a client ID and give it with --client-id");
  answerAtTerminal(["yes"]);
  const added = await f.amc(folder, "add", "pages", service.address, "--client-id", "my-own-client");
  expect(added.code, added.err).toBe(0);
  expect(JSON.parse(readFileSync(join(f.home, "mcp", "pages.json"), "utf8")).server.auth).toEqual({ kind: "oauth2", clientId: "my-own-client" });
}, 120_000);
