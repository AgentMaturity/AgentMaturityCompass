import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { loadActiveCompiledPolicy } from "../src/catalog/compiler/activate.js";
import { resolveConnectorDestination, sendConnectorRequest } from "../src/integrations/connectorTransport.js";
import type { ConnectorChannel } from "../src/integrations/integrationSchema.js";
import { checkScopedEgress } from "../src/residency/checkEgress.js";

const { httpsRequest } = vi.hoisted(() => ({ httpsRequest: vi.fn() }));
vi.mock("node:https", async importOriginal => ({ ...await importOriginal<typeof import("node:https")>(), request: httpsRequest }));
vi.mock("../src/catalog/compiler/activate.js", () => ({ loadActiveCompiledPolicy: vi.fn() }));
vi.mock("../src/residency/checkEgress.js", () => ({ checkScopedEgress: vi.fn() }));

const destination = "https://receiver.example.com";
const teamsUrl = `${destination}/workflows/fixture?sig=url-credential-fixture`;
const bearer = "credential-fixture";
const publicAddress = "8.8.8.8";
const workspace = "/connector-transport-fixture";

function channel(type: ConnectorChannel["type"], url = destination): ConnectorChannel {
  return { type, id: "fixture", enabled: true, url, linkBaseUrl: "https://amc.example.com", secretRef: "vault:fixture" } as ConnectorChannel;
}

function delivery(type: ConnectorChannel["type"] = "https_json") {
  return {
    workspace, channel: channel(type), secret: bearer, timeoutMs: 1000,
    request: { url: destination, method: "POST" as const, body: "{}", headers: {} }
  };
}

const resolve = vi.fn(async (_host: string): Promise<readonly string[]> => [publicAddress]);
const send = vi.fn(async (_request: unknown) => ({ status: 202, body: "" }));
const policy = vi.mocked(loadActiveCompiledPolicy);
const residency = vi.mocked(checkScopedEgress);

function compiled(allowHosts: string[]) {
  return { runtimePolicy: { egress: { allowHosts } } } as NonNullable<ReturnType<typeof loadActiveCompiledPolicy>>;
}

beforeEach(() => {
  vi.resetAllMocks();
  policy.mockReturnValue(null);
  resolve.mockResolvedValue([publicAddress]);
  send.mockResolvedValue({ status: 202, body: "" });
});

describe("connector egress", () => {
  test.each(["https://elsewhere.example.com", "https://receiver.example.com:8443", "http://receiver.example.com"])(
    "refuses unsigned request origin %s before DNS", async (url) => {
      const input = delivery();
      await expect(sendConnectorRequest({ ...input, request: { ...input.request, url } }, { resolve, send }))
        .rejects.toThrow("DELIVERY_CONNECTOR_DESTINATION_REFUSED");
      expect(resolve).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    }
  );

  test("requires the exact signed generic HTTPS endpoint", async () => {
    const input = delivery();
    const target = channel("https_json", `${destination}/events`);
    await expect(sendConnectorRequest({ ...input, channel: target }, { resolve, send }))
      .rejects.toThrow("DELIVERY_CONNECTOR_DESTINATION_REFUSED");
    expect(resolve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  test("requires an active allowlist match even when the connector names the host", async () => {
    policy.mockReturnValue(compiled(["elsewhere.example.com"]));
    await expect(sendConnectorRequest(delivery(), { resolve, send })).rejects.toThrow("DELIVERY_CONNECTOR_EGRESS_REFUSED");
    expect(resolve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  test.each(["127.0.0.1", "169.254.169.254", "::ffff:a00:1"])("refuses an inward DNS answer %s", async (address) => {
    resolve.mockResolvedValue([publicAddress, address]);
    await expect(sendConnectorRequest(delivery(), { resolve, send })).rejects.toThrow("DELIVERY_CONNECTOR_EGRESS_REFUSED");
    expect(send).not.toHaveBeenCalled();
  });

  test("permits an exact private IP only when both the connector and compiled policy explicitly name it", async () => {
    const url = "https://10.4.5.6";
    const input = delivery();
    const request = { ...input, channel: channel("https_json", url), request: { ...input.request, url } };
    await expect(sendConnectorRequest(request, { resolve, send })).rejects.toThrow("DELIVERY_CONNECTOR_EGRESS_REFUSED");
    policy.mockReturnValue(compiled(["10.4.5.6"]));
    await expect(sendConnectorRequest(request, { resolve, send })).resolves.toMatchObject({ status: 202 });
    expect(resolve).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("refuses policy errors and policy or authority changes during DNS", async () => {
    policy.mockImplementationOnce(() => { throw new Error(bearer); });
    await expect(sendConnectorRequest(delivery(), { resolve, send })).rejects.toThrow(/^DELIVERY_CONNECTOR_EGRESS_REFUSED$/);
    const request = { ...delivery(), beforeSend: () => { throw new Error("authority changed"); } };
    resolve.mockImplementationOnce(async () => {
      policy.mockReturnValue(compiled([]));
      return [publicAddress];
    });
    await expect(sendConnectorRequest(request, { resolve, send })).rejects.toThrow("DELIVERY_CONNECTOR_EGRESS_REFUSED");
    policy.mockReturnValue(null);
    await expect(sendConnectorRequest(request, { resolve, send })).rejects.toThrow("authority changed");
    expect(send).not.toHaveBeenCalled();
  });

  test("rechecks residency after DNS", async () => {
    resolve.mockImplementationOnce(async () => {
      residency.mockImplementation(() => { throw new Error(bearer); });
      return [publicAddress];
    });
    await expect(sendConnectorRequest(delivery(), { resolve, send })).rejects.toThrow(/^DELIVERY_CONNECTOR_EGRESS_REFUSED$/);
    expect(residency).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("connector credentials", () => {
  test.each([
    ["jira", Buffer.from("operator@example.com:fixture-token").toString("base64"), "Basic "],
    ["servicenow", bearer, "Bearer "], ["https_json", bearer, "Bearer "], ["splunk_hec", bearer, "Splunk "]
  ] as const)("uses only the %s vault credential for authorization", async (type, secret, prefix) => {
    const input = delivery(type);
    if (type === "splunk_hec") send.mockResolvedValue({ status: 200, body: '{"code":0}' });
    await sendConnectorRequest({ ...input, secret, request: { ...input.request, headers: {
      Host: "wrong.example", Authorization: "wrong-header", Cookie: "raw-cookie", "x-amc-webhook-attempt": "2"
    } } }, { resolve, send });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      url: new URL(destination), headers: { "content-type": "application/json", accept: "application/json",
        "x-amc-webhook-attempt": "2", authorization: `${prefix}${secret}` }, body: "{}"
    }));
  });

  test("refuses missing, malformed and header-injected credentials before network work", async () => {
    for (const secret of ["", "fixture\r\nHost: example.net", "white space"]) {
      await expect(sendConnectorRequest({ ...delivery(), secret }, { resolve, send }))
        .rejects.toThrow(/^DELIVERY_CONNECTOR_CREDENTIAL_REFUSED$/);
    }
    await expect(sendConnectorRequest({ ...delivery("jira"), secret: bearer }, { resolve, send }))
      .rejects.toThrow(/^DELIVERY_CONNECTOR_CREDENTIAL_REFUSED$/);
    expect(resolve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  test("refuses a credential copied into a configured URL or request body", async () => {
    const input = delivery();
    const url = `${destination}/${bearer}`;
    await expect(sendConnectorRequest({ ...input, channel: channel("https_json", url), request: { ...input.request, url } }, { resolve, send }))
      .rejects.toThrow(/^DELIVERY_CONNECTOR_CREDENTIAL_REFUSED$/);
    await expect(sendConnectorRequest({ ...input, request: { ...input.request, body: JSON.stringify({ marker: bearer }) } }, { resolve, send }))
      .rejects.toThrow(/^DELIVERY_CONNECTOR_CREDENTIAL_REFUSED$/);
    expect(resolve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  test("sends a Teams callback only to the complete same-origin vault URL and sends no auth header", async () => {
    const input = delivery("teams");
    expect(resolveConnectorDestination(input.channel, teamsUrl)).toBe(teamsUrl);
    expect(() => resolveConnectorDestination(input.channel, "https://receiver.example.com.evil.example/webhook?token=fixture"))
      .toThrow(/^DELIVERY_CONNECTOR_DESTINATION_REFUSED$/);
    await expect(sendConnectorRequest({ ...input, secret: teamsUrl }, { resolve, send }))
      .rejects.toThrow("DELIVERY_CONNECTOR_DESTINATION_REFUSED");
    await sendConnectorRequest({ ...input, secret: teamsUrl, request: { ...input.request, url: teamsUrl } }, { resolve, send });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ url: new URL(teamsUrl), headers: {
      "content-type": "application/json", accept: "application/json"
    } }));
  });

  test("normalizes transport errors and suppresses redirect replies and unsuccessful response bodies", async () => {
    send.mockRejectedValueOnce(new Error(teamsUrl)).mockResolvedValueOnce({ status: 302, body: teamsUrl });
    await expect(sendConnectorRequest(delivery(), { resolve, send })).rejects.toThrow(/^TRANSPORT_ERROR$/);
    await expect(sendConnectorRequest(delivery(), { resolve, send })).resolves.toEqual({ status: 302, body: "" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  test("refuses oversized and unsuccessful Splunk 2xx replies", async () => {
    send.mockResolvedValueOnce({ status: 200, body: "x".repeat(65_537) })
      .mockResolvedValueOnce({ status: 200, body: JSON.stringify({ code: 7, text: bearer }) });
    await expect(sendConnectorRequest(delivery(), { resolve, send })).rejects.toThrow(/^TRANSPORT_RESPONSE_TOO_LARGE$/);
    await expect(sendConnectorRequest(delivery("splunk_hec"), { resolve, send })).rejects.toThrow(/^DELIVERY_CONNECTOR_RESPONSE_REFUSED$/);
  });
});

test("native HTTPS uses a dedicated verified TLS socket with only the checked addresses", async () => {
  const response = Object.assign(Readable.from([Buffer.from("{}")]), { statusCode: 200 });
  const end = vi.fn((_body: string) => undefined);
  httpsRequest.mockImplementation((_url, _options, receive) => {
    receive(response);
    return Object.assign(new EventEmitter(), { end });
  });
  const input = delivery("servicenow");
  await expect(sendConnectorRequest({ ...input, request: { ...input.request, method: "PATCH" } }, { resolve }))
    .resolves.toEqual({ status: 200, body: "{}" });
  const [url, options] = httpsRequest.mock.calls[0]!;
  expect(url).toEqual(new URL(destination));
  expect(options).toMatchObject({ method: "PATCH", agent: false, rejectUnauthorized: true });
  const callback = vi.fn();
  options.lookup("irrelevant.example.com", { all: true }, callback);
  expect(callback).toHaveBeenCalledWith(null, [{ address: publicAddress, family: 4 }]);
  expect(end).toHaveBeenCalledOnce();
  expect(end).toHaveBeenCalledWith("{}");
});
