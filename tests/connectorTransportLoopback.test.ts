import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { expect, test, vi } from "vitest";
import { sendConnectorRequest } from "../src/integrations/connectorTransport.js";
import { connectorChannelSchema } from "../src/integrations/integrationSchema.js";
import { resolveCommand } from "../src/runtimes/common.js";

vi.mock("../src/residency/checkEgress.js", () => ({ checkScopedEgress: vi.fn() }));
vi.mock("../src/catalog/compiler/activate.js", () => ({
  loadActiveCompiledPolicy: () => ({ runtimePolicy: { egress: { allowHosts: ["connector.fixture.invalid", "127.0.0.1"] } } })
}));
vi.mock("../src/enforce/egressAllowlist.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/enforce/egressAllowlist.js")>();
  // Leave the real checked lookup and HTTPS socket in use. Admit the fixture address only in this test.
  return { ...actual, isNonPublicAddress: (address: string) => address !== "127.0.0.1" && actual.isNonPublicAddress(address) };
});

function makeCertificates(directory: string) {
  const executable = resolveCommand("openssl");
  if (!executable) throw new Error("Install OpenSSL and add it to PATH for the connector TLS fixture.");
  const openssl = (...args: string[]) => execFileSync(executable, args, { cwd: directory, stdio: "ignore", timeout: 10_000 });
  openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=C17 Test CA", "-days", "1",
    "-addext", "basicConstraints=critical,CA:TRUE", "-keyout", "ca.key", "-out", "ca.pem");
  openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=connector.fixture.invalid", "-keyout", "server.key", "-out", "server.csr");
  writeFileSync(join(directory, "server.ext"), "basicConstraints=critical,CA:FALSE\nsubjectAltName=DNS:connector.fixture.invalid\nextendedKeyUsage=serverAuth\n");
  openssl("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "1", "-extfile", "server.ext", "-out", "server.pem");
  return { ca: readFileSync(join(directory, "ca.pem"), "utf8"),
    key: readFileSync(join(directory, "server.key")), cert: readFileSync(join(directory, "server.pem")) };
}

// Loopback only, no network: runs wherever OpenSSL is on PATH (it was opt-in and so never ran). AMC_TEST_CONNECTOR_LOOPBACK=1
// forces it, so a host without OpenSSL fails with the install hint instead of skipping.
test.runIf(process.env.AMC_TEST_CONNECTOR_LOOPBACK === "1" || resolveCommand("openssl") !== null)("pins a real TLS socket and requires the signed CA for a private trust chain (needs OpenSSL on PATH)", async () => {
  const directory = mkdtempSync(join(tmpdir(), "amc-connector-loopback-"));
  const requests: Array<{ sni: string | false | null; authorization?: string; body: string }> = [];
  let server: ReturnType<typeof createServer> | undefined;
  try {
    const { ca, key, cert } = makeCertificates(directory);
    const listener = createServer({ key, cert }, async (request, response) => {
      request.setEncoding("utf8");
      let body = "";
      for await (const chunk of request) body += String(chunk);
      requests.push({ sni: (request.socket as TLSSocket).servername, authorization: request.headers.authorization, body });
      response.writeHead(202, { location: "https://must-not-resolve.invalid/" }).end("accepted");
    });
    server = listener;
    await new Promise<void>((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
    const port = (listener.address() as AddressInfo).port;
    const origin = `https://connector.fixture.invalid:${port}`;
    const channel = connectorChannelSchema.parse({ id: "tls-fixture", enabled: true, type: "https_json", url: origin, port,
      linkBaseUrl: "https://amc.example.com", secretRef: "vault:integrations/tls-fixture/fixture" });
    const request = { workspace: directory, channel, timeoutMs: 4000, secret: JSON.stringify({ origin, value: "fixture-token" }),
      request: { body: '{"event":"fixture"}', url: origin, method: "POST" as const, headers: {} } };
    const resolve = vi.fn(async (name: string) => name === "connector.fixture.invalid" ? ["127.0.0.1"] : []);
    await expect(sendConnectorRequest(request, { resolve })).rejects.toThrow("TRANSPORT_TLS_ERROR");
    expect(requests).toEqual([]);
    await expect(sendConnectorRequest({ ...request, channel: connectorChannelSchema.parse({ ...channel, ca }) }, { resolve }))
      .resolves.toEqual({ status: 202, body: "" });
    expect(resolve.mock.calls).toEqual([["connector.fixture.invalid"], ["connector.fixture.invalid"]]);
    expect(requests).toEqual([{ sni: "connector.fixture.invalid", authorization: "Bearer fixture-token", body: '{"event":"fixture"}' }]);
  } finally {
    if (server?.listening) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    rmSync(directory, { recursive: true, force: true });
  }
});
