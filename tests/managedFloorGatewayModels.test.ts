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

const ALLOW = { models: { allow: [
  { provider: "gemini", origins: [GEMINI, VERTEX], models: ["gemini-1.5-pro", "tuned-ok", "1234"] },
  { provider: "bedrock", origins: [BEDROCK], models: ["anthropic.claude-*"] },
  { provider: "azure", origins: [AZURE], models: ["gpt4o-prod"] },
  { provider: "openai", origins: [OPENAI], models: ["gpt-4o"] }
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
    expect(refusal("azure", `${OPENAI}/v1/chat/completions`, body({ model: "gpt-4o" }))).toMatch(/does not list azure\/gpt-4o/);
  });

  it("takes the model from the address for Gemini and Vertex models/<id>:verb, tunedModels/ and endpoints/", () => {
    installLayer(ALLOW);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro:generateContent`)).toBeNull();
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro`)).toBeNull();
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
    expect(refusal("openai", `${OPENAI}/v1/models`, body(""))).toMatch(notSent);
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

  it("refuses an address with a model segment that does not parse, or that names two models", () => {
    installLayer(ALLOW);
    const unclear = /this request address does not name one model clearly, so it is not sent/;
    expect(refusal("gemini", `${GEMINI}/v1beta/models/`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models//gemini-1.5-pro:generateContent`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro:generateContent:extra`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/cachedContents/abc`)).toMatch(unclear);
    expect(refusal("bedrock", `${BEDROCK}/model/anthropic.claude-3-sonnet`)).toMatch(unclear);
    expect(refusal("azure", `${AZURE}/openai/deployments/`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/x/models/gemini-ultra:generateContent`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/models/gemini-ultra:generateContent`)).toMatch(unclear);
    expect(refusal("bedrock", `${BEDROCK}/model/anthropic.claude-3-sonnet/model/meta.llama3/invoke`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/deployments/gpt35/x`)).toMatch(unclear);
    // One segment parses and another, which an upstream could route on, does not.
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/deployments/`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/cachedContents/c1`)).toMatch(unclear);
  });

  it("matches percent-encoded and mixed-case segment names, and refuses escaped slashes and double encoding", () => {
    installLayer(ALLOW);
    const unclear = /does not name one model clearly/;
    expect(refusal("gemini", `${GEMINI}/v1beta/%6Dodels/gemini-ultra:generateContent`)).toMatch(/does not list gemini\/gemini-ultra/);
    expect(refusal("gemini", `${GEMINI}/v1beta/Models/gemini-ultra:generateContent`)).toMatch(/does not list gemini\/gemini-ultra/);
    expect(refusal("gemini", `${GEMINI}/v1beta/MODELS/gemini-1.5-pro:generateContent`)).toBeNull();
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini%2D1.5-pro:generateContent`)).toBeNull();
    expect(refusal("azure", `${AZURE}/openai/%64eployments/gpt35/chat/completions`)).toMatch(/does not list azure\/gpt35/);
    expect(refusal("bedrock", `${BEDROCK}/%6Dodel/meta.llama3/invoke`)).toMatch(/does not list bedrock\/meta\.llama3/);
    expect(refusal("gemini", `${GEMINI}/v1beta/models%2fgemini-ultra:generateContent`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini%2F1.5-pro:generateContent`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini%5c1.5:generateContent`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/%256Dodels/gemini-ultra:generateContent`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini%E0%A4%A:generateContent`)).toMatch(unclear);
  });

  it("refuses path parameters, a trailing dot on an exact name, and dot segments that change the model", () => {
    installLayer(ALLOW);
    const unclear = /does not name one model clearly/;
    expect(refusal("gemini", `${GEMINI}/v1beta/models;v=1/gemini-ultra:generateContent`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro;x=gemini-ultra:generateContent`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro.:generateContent`)).toMatch(/does not list gemini\/gemini-1\.5-pro\./);
    // The URL parser resolves dot segments, and the gateway sends the same resolved address it checked.
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/../gemini-ultra:generateContent`)).toMatch(/does not list gemini\/gemini-ultra/);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro/%2e%2e/gemini-ultra:generateContent`)).toMatch(/does not list gemini\/gemini-ultra/);
  });

  it("refuses a model or deployment named in the query string", () => {
    installLayer(ALLOW);
    const unclear = /does not name one model clearly/;
    expect(refusal("openai", `${OPENAI}/v1/chat/completions?model=gpt-3.5-turbo`, body({ model: "gpt-4o" }))).toMatch(unclear);
    expect(refusal("openai", `${OPENAI}/v1/chat/completions?Model=gpt-4o`, body({ model: "gpt-4o" }))).toMatch(unclear);
    expect(refusal("azure", `${AZURE}/openai/deployments/gpt4o-prod/chat/completions?deployment=gpt35`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro:generateContent?model_id=x`)).toMatch(unclear);
    expect(refusal("gemini", `${GEMINI}/v1beta/models/gemini-1.5-pro:generateContent?%6Dodel=x`)).toMatch(unclear);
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
