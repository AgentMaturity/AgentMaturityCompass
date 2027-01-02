import { describe, expect, test } from "vitest";
import { AMCClient, createAMCClientFromEnv } from "../src/sdk/amcClient.js";
import { AMCSDKError } from "../src/sdk/errors.js";
import { createOpenAIFetchTransport, instrumentOpenAIClient } from "../src/sdk/integrations/openai.js";

describe("AMCClient SDK ergonomics", () => {
  test("uses environment defaults when config is omitted", () => {
    const prevUrl = process.env.AMC_BRIDGE_URL;
    const prevToken = process.env.AMC_TOKEN;
    process.env.AMC_BRIDGE_URL = "https://env-bridge:7777";
    process.env.AMC_TOKEN = "env-token";

    try {
      const client = new AMCClient({});
      expect(client.bridgeUrl).toBe("https://env-bridge:7777");
      expect(client.token).toBe("env-token");
    } finally {
      process.env.AMC_BRIDGE_URL = prevUrl;
      process.env.AMC_TOKEN = prevToken;
    }
  });

  test("createAMCClientFromEnv builds a usable client", () => {
    const prevUrl = process.env.AMC_BRIDGE_URL;
    process.env.AMC_BRIDGE_URL = "http://localhost:3212/";

    try {
      const client = createAMCClientFromEnv();
      expect(client.bridgeUrl).toBe("http://localhost:3212");
    } finally {
      process.env.AMC_BRIDGE_URL = prevUrl;
    }
  });

  test("createAMCClientFromEnv allows explicit overrides", () => {
    const client = createAMCClientFromEnv({
      bridgeUrl: "https://override-bridge:1234",
      token: "override-token"
    });
    expect(client.bridgeUrl).toBe("https://override-bridge:1234");
    expect(client.token).toBe("override-token");
  });

  test("checks the destination before sending a lease or a report", async () => {
    const { sendBridgeTelemetry } = await import("../src/sdk/amcTelemetry.js");
    const { createAMCMobileFetchBridge } = await import("../src/sdk/mobileFetch.js");
    const { requireBridgeUrl } = await import("../src/sdk/amcGuards.js");
    const event = { sessionId: "fixture", eventType: "agent_stdout" as const, payload: "hello" };
    let calls = 0;
    const fetchImpl = async () => { calls += 1; return new Response(null, { status: 202 }); };
    for (const bridgeUrl of ["http://example.invalid", "http://localhost.example.invalid", "https://amc.invalid/?personal=REDACT",
      "https://person:REDACT@example.invalid", "https://amc.invalid/#REDACT", "https://", "fake://REDACT"]) {
      try { requireBridgeUrl(bridgeUrl); throw new Error("accepted URL"); } catch (error) {
        expect(error).toMatchObject({ code: "INVALID_BRIDGE_URL" });
        expect(String(error)).not.toContain("REDACT");
      }
      expect(() => new AMCClient({ bridgeUrl, token: "fixture", fetchImpl })).toThrow(AMCSDKError);
      expect(() => createAMCMobileFetchBridge({ bridgeUrl, token: "fixture", agentId: "sample", fetchImpl })).toThrow(AMCSDKError);
      await expect(sendBridgeTelemetry({ bridgeUrl, token: "fixture", event, fetchImpl })).rejects.toMatchObject({ code: "INVALID_BRIDGE_URL" });
    }
    expect(calls).toBe(0);
    for (const url of ["http://127.0.0.1:3212", "http://[::1]:3212", "http://localhost:1234", "https://studio.example.org/w/acme"])
      expect(requireBridgeUrl(url + "/")).toBe(url);
  });

  test("a redirect cannot send a model request to another path", async () => {
    const { createServer } = await import("node:http");
    const { once } = await import("node:events");
    let hits = 0;
    const local = createServer((req, res) => {
      if (req.url === "/changed") { hits++; return res.end("{}"); }
      res.writeHead(307, { location: "/changed" }).end();
    }).listen(0, "127.0.0.1");
    try {
      await once(local, "listening");
      const addr = local.address();
      if (!addr || typeof addr !== "object") throw new Error("missing port");
      const client = new AMCClient({ bridgeUrl: `http://127.0.0.1:${addr.port}`, token: "fixture" });
      await expect(client.openaiEmbeddings({ input: "fixture", model: "example" })).rejects.toMatchObject({ code: "NETWORK_ERROR" });
      expect(hits).toBe(0);
    } finally { local.closeAllConnections(); local.close(); }
  });

  test("speech keeps audio bytes through the client, instrumented method and fetch transport", async () => {
    const bytes = new Uint8Array([0, 255, 254, 0, 65, 1, 207, 46]);
    const payload = { model: "speech-fixture", input: "hello", voice: "fixture" };
    const client = new AMCClient({ bridgeUrl: "http://localhost:3212", token: "fixture", fetchImpl: async (url, init) => {
      expect(String(url)).toBe("http://localhost:3212/bridge/openai/v1/audio/speech");
      expect(JSON.parse(String(init?.body))).toEqual(payload);
      return new Response(bytes, { headers: { "content-type": "audio/mpeg", "x-amc-receipt": "signed" } });
    } });
    const reply = await client.openaiAudioSpeech(payload);
    expect(reply.body).toEqual(bytes);
    expect(reply.receipt).toBe("signed");
    expect(reply.contentType).toBe("audio/mpeg");
    const { createHash } = await import("node:crypto");
    expect(reply.bodySha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    const { bridgeFetchResponse } = await import("../src/sdk/bridgeResponse.js");
    expect(reply.body).toBeInstanceOf(Uint8Array);
    (reply.body as Uint8Array).fill(1);
    const adapted = bridgeFetchResponse(reply);
    expect(adapted.headers.get("x-amc-receipt")).toBe("signed");
    expect(new Uint8Array(await adapted.arrayBuffer())).toEqual(bytes);
    const proxy = instrumentOpenAIClient({ audio: { speech: { create: async (_body: unknown) => new Response() } } }, client);
    const wrapped = await proxy.audio.speech.create(payload);
    expect(new Uint8Array(await wrapped.arrayBuffer())).toEqual(bytes);
    const response = await createOpenAIFetchTransport(client)("https://api.openai.com/v1/audio/speech", {
      method: "POST", body: JSON.stringify(payload)
    });
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(response.headers.get("x-amc-receipt")).toBe("signed");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  test("speech keeps JSON errors readable and records the hash of the original bytes", async () => {
    const failure = ' { "error": "bad voice" }\n';
    const client = new AMCClient({ bridgeUrl: "http://localhost:3212", token: "fixture", fetchImpl: async () =>
      new Response(failure, { status: 400, headers: { "content-type": "application/problem+json" } }) });
    const reply = await client.openaiAudioSpeech({ input: "test" });
    expect(reply).toMatchObject({ status: 400, body: { error: "bad voice" } });
    const { createHash } = await import("node:crypto");
    expect(reply.bodySha256).toBe(createHash("sha256").update(failure).digest("hex"));
    const result = await createOpenAIFetchTransport(client)("https://api.openai.com/v1/audio/speech", { method: "POST", body: "{}" });
    expect(result.status).toBe(400);
    expect(await result.text()).toBe(failure);
  });

  test("a copied JSON reply cannot carry a signature for reserialized bytes through either fetch adapter", async () => {
    const { createVercelAIFetchBridge } = await import("../src/sdk/integrations/vercelAiSdk.js");
    const body = '{ "choices" : [ ] }\n';
    const client = new AMCClient({ bridgeUrl: "http://localhost:3212", token: "fixture", fetchImpl: async () =>
      new Response(body, { headers: { "content-type": "application/json", "x-amc-receipt": "signed" } }) });
    const original = await client.openaiChat({ model: "test" });
    for (const transport of [createOpenAIFetchTransport, createVercelAIFetchBridge]) {
      const fetch = transport({ openaiChat: async () => ({ ...original }) } as unknown as AMCClient);
      const result = await fetch("https://api.openai.com/v1/chat/completions", { method: "POST", body: "{}" });
      if (result.headers.get("x-amc-receipt")) expect(await result.text()).toBe(body);
      else expect(await result.json()).toEqual(original.body);
    }
  });

  test("an instrumented speech refusal retains HTTP status and JSON bytes", async () => {
    const json = '{ "error": "operation unavailable" }\n';
    const client = new AMCClient({ bridgeUrl: "http://localhost:3212", token: "fixture", fetchImpl: async () =>
      new Response(json, { status: 403, headers: { "content-type": "application/json" } }) });
    const proxy = instrumentOpenAIClient({ audio: { speech: { create: async (_: unknown) => new Response() } } }, client);
    const result = await proxy.audio.speech.create({ input: "hello" });
    expect(result.status).toBe(403);
    expect(await result.text()).toBe(json);
  });

  test("surfaces actionable network errors", async () => {
    const client = new AMCClient({
      bridgeUrl: "http://localhost:3212",
      fetchImpl: (async () => {
        throw new TypeError("connect ECONNREFUSED");
      }) as typeof fetch
    });
    await expect(client.openaiChat({ model: "gpt-4o-mini", messages: [] })).rejects.toBeInstanceOf(AMCSDKError);
    await expect(client.openaiChat({ model: "gpt-4o-mini", messages: [] })).rejects.toMatchObject({
      code: "NETWORK_ERROR"
    });
  });

  test("blocks nested self-scoring payload keys", async () => {
    const client = new AMCClient({
      bridgeUrl: "http://localhost:3212",
      fetchImpl: (async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch
    });
    await expect(
      client.openaiChat({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: "hello" }],
        metadata: {
          maturityScore: 5
        }
      })
    ).rejects.toMatchObject({
      code: "SELF_SCORING_BLOCKED"
    });
  });
});

describe("OpenAI SDK instrumentation", () => {
  test("routes chat/responses/embeddings/images/audio calls through AMC bridge methods", async () => {
    const calls: string[] = [];
    const amc = {
      openaiChat: async () => {
        calls.push("chat");
        return { body: { kind: "chat" }, status: 200 };
      },
      openaiResponses: async () => {
        calls.push("responses");
        return { body: { kind: "responses" }, status: 200 };
      },
      openaiEmbeddings: async () => {
        calls.push("embeddings");
        return { body: { kind: "embeddings" }, status: 200 };
      },
      openaiImages: async () => {
        calls.push("images");
        return { body: { kind: "images" }, status: 200 };
      },
      openaiAudioSpeech: async () => {
        calls.push("audio");
        return { body: { kind: "audio" }, status: 200 };
      }
    } as unknown as AMCClient;
    const rawClient = {
      chat: { completions: { create: async (_body: unknown) => ({ raw: true }) } },
      responses: { create: async (_body: unknown) => ({ raw: true }) },
      embeddings: { create: async (_body: unknown) => ({ raw: true }) },
      images: { generate: async (_body: unknown) => ({ raw: true }) },
      audio: { speech: { create: async (_body: unknown) => ({ raw: true }) } }
    };

    const instrumented = instrumentOpenAIClient(rawClient, amc);
    const chat = await instrumented.chat.completions.create({ model: "gpt-4o-mini", messages: [] });
    const responses = await instrumented.responses.create({ model: "gpt-4o-mini", input: [] });
    const embeddings = await instrumented.embeddings.create({ model: "text-embedding-3-small", input: "hello" });
    const images = await instrumented.images.generate({ model: "gpt-image-1", prompt: "sunset" });
    const audio = await instrumented.audio.speech.create({ model: "gpt-4o-mini-tts", voice: "alloy", input: "hello" });

    expect((chat as Record<string, unknown>).kind).toBe("chat");
    expect((responses as Record<string, unknown>).kind).toBe("responses");
    expect((embeddings as Record<string, unknown>).kind).toBe("embeddings");
    expect((images as Record<string, unknown>).kind).toBe("images");
    expect(audio).toBeInstanceOf(Response);
    expect(await (audio as unknown as Response).json()).toEqual({ kind: "audio" });
    expect(calls).toEqual(["chat", "responses", "embeddings", "images", "audio"]);
  });

  test("fetch transport routes embeddings/images/audio paths through AMC bridge methods", async () => {
    const amc = {
      openaiChat: async () => ({ body: { path: "chat" }, status: 200, requestId: null, correlationId: null, receipt: null }),
      openaiResponses: async () => ({ body: { path: "responses" }, status: 200, requestId: null, correlationId: null, receipt: null }),
      openaiEmbeddings: async () => ({ body: { path: "embeddings" }, status: 200, requestId: null, correlationId: null, receipt: null }),
      openaiImages: async () => ({ body: { path: "images" }, status: 200, requestId: null, correlationId: null, receipt: null }),
      openaiAudioSpeech: async () => ({ body: { path: "audio" }, status: 200, requestId: null, correlationId: null, receipt: null })
    } as unknown as AMCClient;
    const transport = createOpenAIFetchTransport(amc);

    const embeddingResp = await transport("https://api.openai.com/v1/embeddings", {
      method: "POST",
      body: JSON.stringify({ model: "text-embedding-3-small", input: "hello" })
    });
    const imageResp = await transport("https://api.openai.com/v1/images/generations", {
      method: "POST",
      body: JSON.stringify({ model: "gpt-image-1", prompt: "hello" })
    });
    const audioResp = await transport("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: "alloy", input: "hello" })
    });

    expect((await embeddingResp.json()).path).toBe("embeddings");
    expect((await imageResp.json()).path).toBe("images");
    expect((await audioResp.json()).path).toBe("audio");
  });
});
