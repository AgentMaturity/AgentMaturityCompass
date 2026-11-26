/**
 * HP-22 phase 2: the gateway's forwarded model request under the organisation floor's `models.allow`, on the model the
 * upstream will use (the address for Gemini, Vertex, Bedrock and Azure shapes, else the body), and the refused floor.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { managedGatewayModelRefusal } from "../src/managed/managedFloorMerge.js";
import { installLayer, layer, removeLayer } from "./helpers/managedLayer.js";

const GEMINI = "https://generativelanguage.googleapis.com";
const VERTEX = "https://us-central1-aiplatform.googleapis.com";
const BEDROCK = "https://bedrock-runtime.us-east-1.amazonaws.com";
const AZURE = "https://acme.openai.azure.com";
const OPENAI = "https://api.openai.com";
const OPENROUTER = "https://openrouter.ai";
const ANTHROPIC = "https://api.anthropic.com";

const ALLOW = { models: { allow: [
  { provider: "gemini", origins: [GEMINI, VERTEX], models: ["gemini-1.5-pro", "tuned-ok", "1234"] },
  { provider: "bedrock", origins: [BEDROCK], models: ["anthropic.claude-*"] },
  { provider: "azure", origins: [AZURE], models: ["gpt4o-prod"] },
  { provider: "openai", origins: [OPENAI], models: ["gpt-4o"] },
  { provider: "openrouter", origins: [OPENROUTER], models: ["anthropic/*"] },
  { provider: "anthropic", origins: [ANTHROPIC], models: ["claude-*"] },
  { provider: "plain", origins: ["http://127.0.0.1:9"], models: ["*"] }
] } };

const body = (value: unknown): Buffer => Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
const EMPTY = body({ contents: [] });
const refusal = (provider: string, url: string, payload: Buffer = EMPTY): string | null => managedGatewayModelRefusal(provider, url, payload)?.reason ?? null;

afterEach(() => removeLayer());

describe("gateway models.allow", () => {
  it("does nothing with no floor, or with a floor that has no models section", () => {
    expect(managedGatewayModelRefusal("openai", `${OPENAI}/v1/chat/completions`, body({ model: "anything" }))).toBeNull();
    installLayer({ signing: { required: true } });
    expect(managedGatewayModelRefusal("openai", `${OPENAI}/v1/chat/completions`, body("not json"))).toBeNull();
  });

  it("sends an allowed body model and refuses a disallowed one with an audit row naming the floor", () => {
    installLayer(ALLOW);
    expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body({ model: "gpt-4o" }))).toBeNull();
    const refused = managedGatewayModelRefusal("openai", `${OPENAI}/v1/chat/completions`, body({ model: "gpt-3.5-turbo" }));
    expect(refused?.reason).toBe("managed-floor: models.allow does not list openai/gpt-3.5-turbo at https://api.openai.com (acme-eng #7)");
    expect(refused?.row).toEqual({ auditType: "MANAGED_MODEL_REFUSED", severity: "HIGH", providerId: "openai", reason: refused?.reason });
    // The allowed model at another origin, or under another provider, is refused.
    expect(refusal("openai", "https://evil.example/v1/chat/completions", body({ model: "gpt-4o" }))).toMatch(/does not list openai\/gpt-4o at https:\/\/evil\.example/);
    expect(refusal("xai_grok", `${OPENAI}/v1/chat/completions`, body({ model: "gpt-4o" }))).toMatch(/does not list xai_grok\/gpt-4o/);
  });

  it("takes the model from the address for Gemini and Vertex models/<id>:verb, tunedModels/ and endpoints/", () => {
    installLayer(ALLOW);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro:generateContent`)).toBeNull();
    // Fetching a model's description is not a model call: it is not on the provider's list of model-call endpoints.
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro`)).toMatch(/this endpoint is not covered by the organisation's model list/);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-ultra:streamGenerateContent?alt=sse`)).toMatch(/does not list gemini\/gemini-ultra/);
    expect(refusal("gemini", `${VERTEX}/v1/projects/p/locations/us-central1/publishers/google/models/gemini-1.5-pro:generateContent`)).toBeNull();
    expect(refusal("gemini", `${VERTEX}/v1/projects/p/locations/us-central1/publishers/google/models/gemini-ultra:generateContent`)).toMatch(/gemini\/gemini-ultra/);
    expect(refusal("gemini", `${GEMINI}/v1beta/tunedModels/tuned-ok:generateContent`)).toBeNull();
    expect(refusal("gemini", `${GEMINI}/v1beta/tunedModels/tuned-other:generateContent`)).toMatch(/gemini\/tuned-other/);
    expect(refusal("gemini", `${VERTEX}/v1/projects/p/locations/l/endpoints/1234:predict`)).toBeNull();
    expect(refusal("gemini", `${VERTEX}/v1/projects/p/locations/l/endpoints/9999:predict`)).toMatch(/gemini\/9999/);
  });

  it("takes the model from Bedrock /model/<id>/ and Azure /deployments/<id>", () => {
    installLayer(ALLOW);
    expect(refusal("bedrock", `${BEDROCK}/model/anthropic.claude-3-sonnet/invoke`)).toBeNull();
    expect(refusal("bedrock", `${BEDROCK}/model/meta.llama3-70b/invoke`)).toMatch(/does not list bedrock\/meta\.llama3-70b/);
    expect(refusal("azure", `${AZURE}/openai/deployments/gpt4o-prod/chat/completions?api-version=2024-06-01`)).toBeNull();
    expect(refusal("azure", `${AZURE}/openai/deployments/gpt35/chat/completions?api-version=2024-06-01`)).toMatch(/does not list azure\/gpt35/);
  });

  it("refuses an address and body that name different models, even when both are allowed elsewhere", () => {
    installLayer(ALLOW);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro:generateContent`, body({ model: "tuned-ok" })))
      .toBe("managed-floor: models.allow is set (acme-eng #7), and this request names gemini-1.5-pro in its address but tuned-ok in its body, so it is not sent");
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro:generateContent`, body({ model: "gemini-1.5-pro" }))).toBeNull();
  });

  it("refuses a body that is not JSON, repeats a key, or names no model", () => {
    installLayer(ALLOW);
    const notSent = /this request body is not JSON with each key once, so it is not sent/;
    expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body("model=gpt-4o"))).toMatch(notSent);
    expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body(""))).toMatch(notSent);
    expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body('{"model":"gpt-4o","model":"gpt-3.5-turbo"}'))).toMatch(notSent);
    // An escaped spelling of the same key is the same key.
    expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body('{"model":"gpt-4o","mod\\u0065l":"gpt-3.5-turbo"}'))).toMatch(notSent);
    expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body({ messages: [] }))).toMatch(/this request names no model, so it is not sent/);
    expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body({ model: 4 }))).toMatch(/names no model/);
    // Model listing is not a model call: refused as not covered unless models.nonModelPaths lists it.
    expect(refusal("openai", `${OPENAI}/v1/models`, body(""))).toMatch(/this endpoint is not covered/);
  });

  it("refuses an unterminated body at once instead of hanging the gateway", () => {
    installLayer(ALLOW);
    for (const text of ['{"model', '{"model":"gpt-4o', '{"a\\', '"'] as const) {
      expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body(text))).toMatch(/is not JSON with each key once/);
    }
  });

  it("refuses a top-level key that spells model in another case, which a case-blind upstream could read", () => {
    installLayer(ALLOW);
    expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body({ model: "gpt-4o", Model: "gpt-3.5-turbo" }))).toMatch(/does not name one model clearly/);
    expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body({ MODEL: "gpt-3.5-turbo" }))).toMatch(/does not name one model clearly/);
    // A nested `model` is the request's own content, not the model it is sent to.
    expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body({ model: "gpt-4o", metadata: { Model: "x" } }))).toBeNull();
  });

  // Review M4 (allow-list): an address is accepted only in strict plain form and only on a model-call endpoint shape, so
  // these, which an earlier build refused as "does not name one model clearly", are now refused as one of those two.
  const NOT_PLAIN = /this request address is not in the plain form the organisation floor accepts, so it is not sent/;
  const UNCOVERED = /this endpoint is not covered by the organisation's model list, so it is not sent/;

  it("refuses an address with a model segment that does not parse, or that names two models", () => {
    installLayer(ALLOW);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/`)).toMatch(NOT_PLAIN);
    expect(refusal("gemini", `${GEMINI}/v1beta/models//gemini-1.5-pro:generateContent`)).toMatch(NOT_PLAIN);
    expect(refusal("azure", `${AZURE}/openai/deployments/`)).toMatch(NOT_PLAIN);
    for (const [provider, url] of [["gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro:generateContent:extra`], ["gemini", `${GEMINI}/v1beta/cachedContents/abc`],
      ["bedrock", `${BEDROCK}/model/anthropic.claude-3-sonnet`], ["gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/x/models/gemini-ultra:generateContent`],
      ["gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/models/gemini-ultra:generateContent`], ["bedrock", `${BEDROCK}/model/anthropic.claude-3-sonnet/model/meta.llama3/invoke`],
      ["gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/deployments/gpt35/x`], ["gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/cachedContents/c1`]] as const) {
      expect(refusal(provider, url)).toMatch(UNCOVERED);
    }
  });

  it("matches mixed-case segment names, and refuses any escape, escaped slashes and double encoding", () => {
    installLayer(ALLOW);
    expect(refusal("gemini", `${GEMINI}/v1beta/Models/gemini-ultra:generateContent`)).toMatch(/does not list gemini\/gemini-ultra/);
    expect(refusal("gemini", `${GEMINI}/v1beta/MODELS/gemini-1.5-pro:generateContent`)).toBeNull();
    for (const [provider, url] of [["gemini", `${GEMINI}/v1beta/%6Dodels/gemini-ultra:generateContent`], ["gemini", `${GEMINI}/v1beta/models/gemini%2D1.5-pro:generateContent`],
      ["azure", `${AZURE}/openai/%64eployments/gpt35/chat/completions`], ["bedrock", `${BEDROCK}/%6Dodel/meta.llama3/invoke`],
      ["gemini", `${GEMINI}/v1beta/models%2fgemini-ultra:generateContent`], ["gemini", `${GEMINI}/v1beta/models/gemini%2F1.5-pro:generateContent`],
      ["gemini", `${GEMINI}/v1beta/models/gemini%5c1.5:generateContent`], ["gemini", `${GEMINI}/v1beta/%256Dodels/gemini-ultra:generateContent`],
      ["gemini", `${GEMINI}/v1beta/models/gemini%E0%A4%A:generateContent`]] as const) {
      expect(refusal(provider, url)).toMatch(NOT_PLAIN);
    }
  });

  it("refuses path parameters, a trailing dot and dot segments, plain or escaped", () => {
    installLayer(ALLOW);
    expect(refusal("gemini", `${GEMINI}/v1beta/models;v=1/gemini-ultra:generateContent`)).toMatch(NOT_PLAIN);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro;x=gemini-ultra:generateContent`)).toMatch(NOT_PLAIN);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro.`)).toMatch(NOT_PLAIN);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/../gemini-ultra:generateContent`)).toMatch(NOT_PLAIN);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/%2e%2e/gemini-ultra:generateContent`)).toMatch(NOT_PLAIN);
  });

  it("refuses a model, deployment, engine or alias named in the query string; Azure's api-version passes", () => {
    installLayer(ALLOW);
    const query = /names a model, deployment, engine or alias in its query string/;
    expect(refusal("openai", `${OPENAI}/v1/chat/completions?model=gpt-3.5-turbo`, body({ model: "gpt-4o" }))).toMatch(query);
    expect(refusal("openai", `${OPENAI}/v1/chat/completions?Model=gpt-4o`, body({ model: "gpt-4o" }))).toMatch(query);
    expect(refusal("azure", `${AZURE}/openai/deployments/gpt4o-prod/chat/completions?deployment=gpt35`)).toMatch(query);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro:generateContent?model_id=x`)).toMatch(query);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro:generateContent?%6Dodel=x`)).toMatch(query);
    expect(refusal("openai", `${OPENAI}/v1/chat/completions?engine=x`, body({ model: "gpt-4o" }))).toMatch(query);
    expect(refusal("azure", `${AZURE}/openai/deployments/gpt4o-prod/chat/completions?api-version=2024-06-01`)).toBeNull();
  });

  it("refuses a forwarded header that could choose the model or deployment", () => {
    installLayer(ALLOW);
    const sent = (headers: string[]) => managedGatewayModelRefusal("openai", `${OPENAI}/v1/chat/completions`, body({ model: "gpt-4o" }), headers)?.reason ?? null;
    expect(sent(["content-type", "x-amc-lease"])).toBeNull();
    expect(sent(["content-type", "X-Model"])).toBe("managed-floor: models.allow is set (acme-eng #7), and this request carries a x-model header that could choose the model, so it is not sent");
    expect(sent(["x-ms-deployment-id"])).toMatch(/carries a x-ms-deployment-id header/);
  });

  it("refuses every forwarded request while the floor is refused, with or without a models section", () => {
    installLayer(ALLOW);
    rmSync(join(layer.dir!, "managed-roots.json"));
    const refused = managedGatewayModelRefusal("openai", `${OPENAI}/v1/chat/completions`, body({ model: "gpt-4o" }));
    expect(refused?.reason).toMatch(/^managed-floor: the organisation floor installed on this machine cannot be used/);
    expect(refused?.row.auditType).toBe("MANAGED_MODEL_REFUSED");
  });
});

// Review M4: model choice outside the checked `model`, decoy models, and headers. Each case was sent before this fix.
describe("gateway models.allow: what the check reads is what the upstream uses (review M4)", () => {
  const OR_CHAT = `${OPENROUTER}/api/v1/chat/completions`;
  const ok = { model: "anthropic/claude-sonnet-4", messages: [] };

  it("M4-1: refuses OpenRouter fallback lists, presets, routes, provider routing and wrapped models", () => {
    // MUTATION: drop the body-key check in gatewayModelReason and these are sent.
    installLayer(ALLOW);
    expect(refusal("openrouter", OR_CHAT, body(ok))).toBeNull();
    expect(refusal("openrouter", OR_CHAT, body({ ...ok, models: ["openai/gpt-5"] })))
      .toBe("managed-floor: models.allow is set (acme-eng #7), and this request body carries a models key that could choose the model, so it is not sent");
    for (const key of ["preset", "route", "provider", "extra_body", "engine", "deployment", "modelId", "fallback_models"]) {
      expect(refusal("openrouter", OR_CHAT, body({ ...ok, [key]: "x" }))).toMatch(new RegExp(`carries a ${key} key that could choose the model`));
    }
    expect(refusal("openrouter", OR_CHAT, body({ ...ok, extra_body: { model: "openai/gpt-5" } }))).toMatch(/carries a extra_body key/);
    // An unknown provider is strict too.
    expect(refusal("plain", "http://127.0.0.1:9/v1/chat/completions", body({ model: "x", route: "fallback" }))).toMatch(/carries a route key/);
  });

  it("M4-1: refuses router and alias model values, and fallback-list spellings that a wildcard pattern would match", () => {
    installLayer(ALLOW);
    const alias = /a router or alias that picks the model itself, so it is not sent/;
    expect(refusal("openrouter", OR_CHAT, body({ model: "openrouter/auto" }))).toMatch(alias);
    expect(refusal("openrouter", OR_CHAT, body({ model: "anthropic/@preset/cheap" }))).toMatch(alias);
    expect(refusal("openrouter", OR_CHAT, body({ model: "@preset/cheap" }))).toMatch(alias);
    expect(refusal("openrouter", OR_CHAT, body({ model: "anthropic/claude-sonnet-4,openai/gpt-5" }))).toMatch(alias);
    expect(refusal("openrouter", OR_CHAT, body({ model: "anthropic/claude|openai/gpt-5" }))).toMatch(alias);
    expect(refusal("plain", "http://127.0.0.1:9/v1/chat/completions", body({ model: "auto" }))).toMatch(alias);
  });

  it("M4-1: Bedrock's inference wrapper is harmless, but a model inside it is refused (one level down)", () => {
    installLayer(ALLOW);
    const converse = `${BEDROCK}/model/anthropic.claude-3-sonnet/converse`;
    expect(refusal("bedrock", converse, body({ messages: [], additionalModelRequestFields: { top_k: 5 } }))).toBeNull();
    expect(refusal("bedrock", converse, body({ messages: [], additionalModelRequestFields: { model: "meta.llama3" } })))
      .toMatch(/carries a additionalModelRequestFields\.model key that could choose the model/);
    // The same key is not harmless for a provider whose table does not name it.
    expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body({ model: "gpt-4o", additionalModelRequestFields: {} }))).toMatch(/carries a additionalModelRequestFields key/);
  });

  it("M4-2: forwards only the provider's model-call endpoints, as POST, and refuses the rest by name", () => {
    // MUTATION: make the endpoint check return true and the async-invoke and engines decoys are sent.
    installLayer(ALLOW);
    const uncovered = "managed-floor: models.allow is set (acme-eng #7), and this endpoint is not covered by the organisation's model list, so it is not sent";
    expect(refusal("bedrock", `${BEDROCK}/async-invoke`, body({ model: "anthropic.claude-3", modelId: "meta.llama3-70b", modelInput: {} }))).toBe(uncovered);
    expect(refusal("openai", `${OPENAI}/v1/engines/davinci-002/completions`, body({ model: "gpt-4o", prompt: "x" }))).toBe(uncovered);
    expect(refusal("anthropic", `${ANTHROPIC}/v1/messages/batches`, body({ model: "claude-3", requests: [] }))).toBe(uncovered);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro:batchGenerateContent`, body({ requests: [] }))).toBe(uncovered);
    expect(refusal("openai", `${OPENAI}/v1/batches`, body({ model: "gpt-4o", input_file_id: "f" }))).toBe(uncovered);
    expect(refusal("openai", `${OPENAI}/v1/threads/runs`, body({ model: "gpt-4o", assistant_id: "a" }))).toBe(uncovered);
    expect(refusal("openai", `${OPENAI}/v1/files`, body({ model: "gpt-4o" }))).toBe(uncovered);
    expect(managedGatewayModelRefusal("openai", `${OPENAI}/v1/chat/completions`, body({ model: "gpt-4o" }), [], { method: "PUT" })?.reason).toBe(uncovered);
    // The covered shapes, each provider's own.
    expect(refusal("openai", `${OPENAI}/v1/chat/completions`, body({ model: "gpt-4o" }))).toBeNull();
    expect(refusal("openai", `${OPENAI}/v1/responses`, body({ model: "gpt-4o" }))).toBeNull();
    expect(refusal("anthropic", `${ANTHROPIC}/v1/messages`, body({ model: "claude-3" }))).toBeNull();
    expect(refusal("openrouter", OR_CHAT, body(ok))).toBeNull();
    expect(refusal("bedrock", `${BEDROCK}/model/anthropic.claude-3-sonnet/converse-stream`, body({ messages: [] }))).toBeNull();
    expect(refusal("azure", `${AZURE}/openai/deployments/gpt4o-prod/chat/completions`, body({ messages: [] }))).toBeNull();
    expect(refusal("gemini", `${VERTEX}/v1/projects/p/locations/l/publishers/google/models/gemini-1.5-pro:streamGenerateContent`)).toBeNull();
    // Endpoint shapes are read after the upstream's own base path.
    expect(managedGatewayModelRefusal("openai", `${OPENAI}/proxy/v1/chat/completions`, body({ model: "gpt-4o" }), [], { basePath: "/proxy" })).toBeNull();
    expect(managedGatewayModelRefusal("openai", `${OPENAI}/proxy/v1/batches`, body({ model: "gpt-4o" }), [], { basePath: "/proxy" })?.reason).toBe(uncovered);
  });

  it("M4-2: an operator may forward non-model endpoints by path prefix with models.nonModelPaths (default none)", () => {
    installLayer({ models: { ...ALLOW.models, nonModelPaths: ["/v1/models"] } });
    const list = (path: string) => managedGatewayModelRefusal("openai", `${OPENAI}${path}`, Buffer.alloc(0), ["accept"], { method: "GET" })?.reason ?? null;
    expect(list("/v1/models")).toBeNull();
    expect(list("/v1/models/gpt-4o")).toBeNull();
    expect(list("/v1/modelsx")).toMatch(/this endpoint is not covered/);
    // Headers are still checked on a listed path.
    expect(managedGatewayModelRefusal("openai", `${OPENAI}/v1/models`, Buffer.alloc(0), ["x-portkey-config"], { method: "GET" })?.reason).toMatch(/x-portkey-config/);
  });

  it("M4-4: forwards only listed request headers; a router config header is refused by name, hop-by-hop and AMC's own pass", () => {
    // MUTATION: let every header through and x-portkey-config is sent.
    installLayer(ALLOW);
    const sent = (provider: string, url: string, headers: string[]) => managedGatewayModelRefusal(provider, url, body({ model: provider === "anthropic" ? "claude-3" : "gpt-4o" }), headers)?.reason ?? null;
    const chat = `${OPENAI}/v1/chat/completions`;
    expect(sent("openai", chat, ["host", "connection", "content-type", "content-length", "accept", "user-agent", "x-stainless-lang", "x-stainless-retry-count",
      "openai-organization", "authorization", "x-amc-lease", "x-amc-agent-id", "transfer-encoding", "keep-alive"])).toBeNull();
    expect(sent("anthropic", `${ANTHROPIC}/v1/messages`, ["anthropic-version", "anthropic-beta", "x-api-key"])).toBeNull();
    expect(sent("openai", chat, ["x-portkey-config"]))
      .toBe("managed-floor: models.allow is set (acme-eng #7), and this request carries a x-portkey-config header, which a routing gateway reads to choose the model, so it is not sent");
    expect(sent("openai", chat, ["X-Custom-Thing"]))
      .toBe("managed-floor: models.allow is set (acme-eng #7), and this request carries a x-custom-thing header, which is not on the list of headers forwarded to openai, so it is not sent");
    // Exact names only: an unlisted name under a listed family is refused.
    expect(sent("openai", chat, ["x-stainless-route"])).toMatch(/carries a x-stainless-route header, which is not on the list/);
    // A provider's own header is not listed for another provider.
    expect(sent("openai", chat, ["anthropic-version"])).toMatch(/carries a anthropic-version header, which is not on the list/);
  });
});

describe("forward proxy and CONNECT under models.allow (review M4-3)", () => {
  it("refuses known model-provider hosts and the floor's own origins; with proxyTraffic refuse-all, every host", async () => {
    const { managedProxyHostRefusal } = await import("../src/managed/managedFloorMerge.js");
    expect(managedProxyHostRefusal("api.openai.com")).toBeNull(); // no floor: unchanged
    installLayer(ALLOW);
    for (const host of ["api.openai.com", "API.Anthropic.com.", "openrouter.ai", "acme.openai.azure.com", "bedrock-runtime.eu-west-1.amazonaws.com",
      "us-central1-aiplatform.googleapis.com", "generativelanguage.googleapis.com", "127.0.0.1"]) {
      expect(managedProxyHostRefusal(host)?.reason).toMatch(/^managed-floor: models.allow is set \(acme-eng #7\), and .* is a model provider's host, so the gateway's proxy does not open it/);
    }
    expect(managedProxyHostRefusal("registry.npmjs.org")).toBeNull();
    installLayer({ models: { ...ALLOW.models, proxyTraffic: "refuse-all" } });
    expect(managedProxyHostRefusal("registry.npmjs.org")?.reason).toMatch(/models.proxyTraffic is refuse-all/);
    expect(managedProxyHostRefusal("registry.npmjs.org")?.row).toMatchObject({ auditType: "MANAGED_MODEL_REFUSED", severity: "HIGH", host: "registry.npmjs.org" });
    // A floor that cannot be used refuses every proxied host, as it refuses every forwarded request.
    rmSync(join(layer.dir!, "managed-roots.json"));
    expect(managedProxyHostRefusal("registry.npmjs.org")?.reason).toMatch(/^managed-floor: the organisation floor installed on this machine cannot be used/);
  });
});

describe("gateway models.allow: review follow-ups (path normal form, key case)", () => {
  it("refuses routing keys in any case and keys that are not plain ASCII, at the top level and one level down", () => {
    // MUTATION: compare ROUTING_KEYS without lower-casing and Preset is sent.
    installLayer(ALLOW);
    const chat = `${OPENROUTER}/api/v1/chat/completions`;
    for (const key of ["Preset", "ROUTE", "Extra_Body", "Provider", "mоdel", "preſet"]) {
      expect(refusal("openrouter", chat, body({ model: "anthropic/claude-sonnet-4", [key]: "x" }))).toMatch(/key that could choose the model/);
    }
    const converse = `${BEDROCK}/model/anthropic.claude-3-sonnet/converse`;
    expect(refusal("bedrock", converse, body({ additionalModelRequestFields: { Route: "x" } }))).toMatch(/carries a additionalModelRequestFields\.Route key/);
    expect(refusal("bedrock", converse, body({ additionalModelRequestFields: { "top k": 1 } }))).toMatch(/additionalModelRequestFields\.top/);
  });
});

describe("gateway models.allow: the address allow-list (review M4, path shape)", () => {
  const FLOOR = { models: { ...ALLOW.models, nonModelPaths: ["/v1/models", "/v1beta/models"] } };
  // Every one of these is refused: not plain form, a query that names a model, or not a covered model call. None is exempt.
  const HOSTILE: readonly string[] = [
    "/v1/models;x/../chat/completions", "/v1/models/..;/chat/completions", "/v1/models/gpt-4o;v=1", "/v1/chat/completions;x", "/v1/models/x;/chat/completions",
    "/v1/models/%2e%2e/%2e%2e/v1/batches", "/v1/models/%2E", "/v1/models/a%2Fb", "/v1/models/a%2fb", "/v1/models/..%2Fchat/completions",
    "/v1/models/a%5Cb", "/v1/models/a%5cb", "/v1/models/%25", "/v1/models/%252e", "/v1/models/a%00", "/v1/models/%00/chat/completions",
    "/v1/models//chat/completions", "//v1/chat/completions", "/v1/models/", "/v1/models/gpt-4o.", "/v1/models/./x.", "/v1/chat/completions.",
    "/V1/CHAT/COMPLETIONS/../../v1/batches", "/v1/models/a,b", "/v1/models/a=b", "/v1/models/a!b", "/v1/models/a$b", "/v1/models/a&b", "/v1/models/a'b",
    "/v1/models/a(b)", "/v1/models/a*b", "/v1/models/a+b", "/v1/models/a b", "/v1/models/\u0430pi", "/v1/models/gpt\u20114o", "/v1/mod\u0435ls/x",
    `/v1/models/${"a".repeat(1100)}`, "/v1/models:list/x", "/v1beta/models:x/gemini-1.5-pro:generateContent", "/v1/models/gpt-4o?model=x",
    "/v1/models/gpt-4o?engine=e", "/v1/models/gpt-4o?alias=a", "/v1/batches", "/v1/files/f/content", "/v1/threads/t/runs"
  ];
  // Model-call endpoints in any letter case are never exempt by a prefix, even one that would otherwise cover them.
  const CASE_VARIANTS = ["/V1/Chat/Completions", "/v1beta/Models/gemini-ultra:generateContent", "/v1beta/models/gemini-ultra:GENERATECONTENT"];

  it("refuses every hostile address, in plain-form, query or coverage terms, and exempts none of them", () => {
    // MUTATION: move the nonModelPaths exemption before the endpoint classification and the case variants are exempted.
    installLayer(FLOOR);
    expect(HOSTILE.length).toBeGreaterThanOrEqual(40);
    for (const path of HOSTILE) {
      for (const method of ["GET", "POST"]) {
        const reason = managedGatewayModelRefusal("openai", `${OPENAI}${path}`, body({ model: "gpt-4o" }), [], { method })?.reason ?? null;
        expect([path, method, reason]).toEqual([path, method, expect.stringMatching(/not in the plain form|in its query string|not covered by the organisation's model list/)]);
      }
    }
    for (const path of CASE_VARIANTS) {
      const reason = managedGatewayModelRefusal("gemini", `${GEMINI}${path}`, body({ model: "gemini-ultra" }), [], { method: "GET" })?.reason ?? null;
      expect([path, reason]).toEqual([path, expect.stringMatching(/not covered by the organisation's model list/)]);
    }
  });

  it("accepts every real endpoint shape in the provider table with the right model, and each accepted path is its own normal form", () => {
    // MUTATION: add ; to the plain-form character set and the ;-paths in the hostile table are accepted under /v1/models.
    installLayer({ models: { allow: [
      { provider: "openai", origins: [OPENAI], models: ["m-openai"] }, { provider: "anthropic", origins: [ANTHROPIC], models: ["m-anthropic"] },
      { provider: "openrouter", origins: [OPENROUTER], models: ["m/openrouter"] }, { provider: "gemini", origins: [GEMINI, VERTEX], models: ["m-gemini"] },
      { provider: "bedrock", origins: [BEDROCK], models: ["anthropic.claude-3-sonnet-20240229-v1:0"] }, { provider: "azure", origins: [AZURE], models: ["m-azure"] },
      { provider: "plain", origins: ["http://127.0.0.1:9"], models: ["m-plain"] }] } });
    const shapes: ReadonlyArray<readonly [string, string, string, unknown]> = [
      ...["/v1/chat/completions", "/v1/completions", "/v1/embeddings", "/v1/responses", "/v1/moderations", "/v1/images/generations", "/v1/audio/speech", "/chat/completions"]
        .map(path => ["openai", OPENAI, path, { model: "m-openai" }] as const),
      ...["/v1/messages", "/v1/messages/count_tokens", "/v1/complete"].map(path => ["anthropic", ANTHROPIC, path, { model: "m-anthropic" }] as const),
      ...["/api/v1/chat/completions", "/api/v1/completions", "/api/v1/embeddings", "/api/v1/responses"].map(path => ["openrouter", OPENROUTER, path, { model: "m/openrouter" }] as const),
      ...["generateContent", "streamGenerateContent", "countTokens", "embedContent"].map(verb => ["gemini", GEMINI, `/v1beta/models/m-gemini:${verb}`, {}] as const),
      ["gemini", GEMINI, "/v1/tunedModels/m-gemini:generateContent", {}], ["gemini", GEMINI, "/v1beta/openai/chat/completions", { model: "m-gemini" }],
      ...["generateContent", "streamGenerateContent", "countTokens", "predict", "rawPredict", "streamRawPredict"]
        .map(verb => ["gemini", VERTEX, `/v1/projects/p/locations/us-central1/publishers/google/models/m-gemini:${verb}`, {}] as const),
      ["gemini", VERTEX, "/v1beta1/projects/p/locations/l/endpoints/m-gemini:predict", {}],
      ...["invoke", "invoke-with-response-stream", "converse", "converse-stream", "count-tokens"]
        .map(verb => ["bedrock", BEDROCK, `/model/anthropic.claude-3-sonnet-20240229-v1:0/${verb}`, {}] as const),
      ...["chat/completions", "completions", "embeddings"].map(verb => ["azure", AZURE, `/openai/deployments/m-azure/${verb}`, {}] as const),
      ...["chat/completions", "responses", "embeddings"].map(verb => ["azure", AZURE, `/openai/v1/${verb}`, { model: "m-azure" }] as const),
      ["plain", "http://127.0.0.1:9", "/v1/messages", { model: "m-plain" }]
    ];
    for (const [provider, origin, path, payload] of shapes) {
      expect([provider, path, managedGatewayModelRefusal(provider, `${origin}${path}`, body(payload))?.reason ?? null]).toEqual([provider, path, null]);
      // Normal form: the parser, a decode and re-encode, and the bytes all agree; so the gateway sends the bytes it checked.
      expect(new URL(`${origin}${path}`).pathname).toBe(path);
      expect(encodeURI(decodeURIComponent(path))).toBe(path);
      // The model is read from where the provider reads it: a different one there is refused by name.
      const other = provider === "bedrock" ? path.replace("anthropic.claude-3-sonnet-20240229-v1:0", "meta.llama3-70b-v1:0") : path.replace(/m-(gemini|azure)/, "zz-$1");
      if (other !== path) expect(managedGatewayModelRefusal(provider, `${origin}${other}`, body(payload))?.reason).toMatch(/does not list/);
    }
  });
});

describe("gateway models.allow: what real clients send (review follow-up)", () => {
  it("accepts the AWS SDK's escaped colon in Bedrock's model segment only, read as the colon Bedrock reads", () => {
    installLayer({ models: { allow: [{ provider: "bedrock", origins: [BEDROCK], models: ["anthropic.claude-3-sonnet-20240229-v1:0"] },
      { provider: "openai", origins: [OPENAI], models: ["gpt-4o"] }] } });
    expect(refusal("bedrock", `${BEDROCK}/model/anthropic.claude-3-sonnet-20240229-v1%3A0/converse`, body({ messages: [] }))).toBeNull();
    expect(refusal("bedrock", `${BEDROCK}/model/anthropic.claude-3-sonnet-20240229-v1%3a0/invoke`, body({}))).toBeNull();
    expect(refusal("bedrock", `${BEDROCK}/model/meta.llama3-70b-v1%3A0/converse`, body({}))).toMatch(/does not list bedrock\/meta\.llama3-70b-v1:0/);
    const notPlain = /not in the plain form the organisation floor accepts/;
    expect(refusal("bedrock", `${BEDROCK}/model/anthropic.claude-3-sonnet-20240229-v1%3A0/con%3Averse`, body({}))).toMatch(notPlain);
    expect(refusal("bedrock", `${BEDROCK}/model/anthropic.claude%2F3/converse`, body({}))).toMatch(notPlain);
    expect(refusal("openai", `${OPENAI}/v1/chat%3Acompletions`, body({ model: "gpt-4o" }))).toMatch(notPlain);
  });

  it("forwards the headers Node's fetch and the official SDKs send", () => {
    installLayer(ALLOW);
    const chat = `${OPENAI}/v1/chat/completions`;
    expect(managedGatewayModelRefusal("openai", chat, body({ model: "gpt-4o" }), ["accept", "accept-language", "sec-fetch-mode", "user-agent", "accept-encoding",
      "x-stainless-helper", "x-stainless-helper-method", "x-stainless-timeout", "content-type", "connection"])).toBeNull();
    expect(managedGatewayModelRefusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro:generateContent`, body({ contents: [] }), ["x-goog-api-client", "x-goog-user-project"])).toBeNull();
  });
});
