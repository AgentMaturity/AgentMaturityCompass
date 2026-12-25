import { describe, expect, it } from "vitest";
import { BRIDGE_MODEL_ROUTES, matchBridgeRoute } from "../src/bridge/bridgeModelRouter.js";
import { generateBridgeOpenApiSpec } from "../src/setup/integrationScaffold.js";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";

const expected = [
  ["openai", "chat_completions", "v1/chat/completions"],
  ["openai", "responses", "v1/responses"],
  ["openai", "batches", "v1/batches"],
  ["openai", "embeddings", "v1/embeddings"],
  ["openai", "images", "v1/images/generations"],
  ["openai", "audio", "v1/audio/speech"],
  ["anthropic", "messages", "v1/messages"],
  ["gemini", "generate_content", "v1beta/models/{model}:generateContent"],
  ["openrouter", "chat_completions", "v1/chat/completions"],
  ["xai", "chat_completions", "v1/chat/completions"],
  ["local", "chat_completions", "v1/chat/completions"]
] as const;

describe("Bridge model routes", () => {
  it("keeps a concrete SDK example for every published model path", () => {
    expect(BRIDGE_MODEL_ROUTES).toEqual(expected.map(([provider, , suffix]) =>
      `/bridge/${provider}/${suffix.replace("{model}", "gemini-1.5-pro")}`));
    for (const route of BRIDGE_MODEL_ROUTES) expect(matchBridgeRoute(route)).toBeTruthy();
  });

  it.each(expected)("preserves the %s %s gateway path and refuses extra segments", (provider, requestKind, template) => {
    const suffix = template.replace("{model}", "example%2Dlocal");
    const path = `/bridge/${provider}/${suffix}`;
    expect(matchBridgeRoute(path)).toEqual({ provider, requestKind, incomingPath: path,
      gatewayPath: `/${provider === "xai" ? "grok" : provider}/${suffix}`, modelFromPath: provider === "gemini" ? "example-local" : null });
    for (const other of [path + "/", path + "/other", path + "?unused=1", path.slice(1)]) expect(matchBridgeRoute(other)).toBeNull();
  });

  it("publishes the real lease requirement for every model and hook in both documents", () => {
    for (const { paths } of [generateBridgeOpenApiSpec(), generateFullOpenApiSpec()]) {
      for (const [provider, , suffix] of expected) {
        const path = `/bridge/${provider}/${suffix}`;
        expect(paths[path]?.post, path).toMatchObject({ security: [{ leaseToken: [] }],
          requestBody: { required: true }, responses: { "401": {}, "403": {} } });
      }
      expect(paths["/bridge/gemini/v1beta/models/{model}:generateContent"]?.post).toMatchObject({
        parameters: [{ name: "model", in: "path", required: true }] });
      expect(paths["/bridge/hooks/control/v1"]?.post).toMatchObject({
        parameters: [{ in: "header", name: "x-amc-hook-provider", required: true,
          schema: { enum: ["claude-code", "gemini-cli", "pi", "dsh"] } }]
      });
      expect(paths["/bridge/hooks/session/v1"]?.post).toMatchObject({
        parameters: [{ in: "header", name: "x-amc-hook-provider", required: false,
          schema: { enum: ["claude-code", "codex"], default: "claude-code" } }]
      });
      for (const suffix of ["embeddings", "images/generations", "audio/speech"]) {
        const path = "/bridge/openai/v1/" + suffix;
        const description = (paths[path]!.post as { description: string }).description;
        for (const setting of ["gateway:inference", path.slice("/bridge".length), "allowedNonChatOperations", "unchecked"])
          expect(description, path).toContain(setting);
        expect(description).not.toContain("gateway:llm");
      }

      for (const report of ["/bridge/evidence", "/bridge/telemetry"]) {
        const description = (paths[report]!.post as { description: string }).description;
        for (const detail of ["bridge:report", "gateway:llm", "wildcard"]) expect(description, report).toContain(detail);
      }
      expect(paths["/bridge/health"]?.get).toMatchObject({ security: [] });
      expect(paths["/bridge/lease/verify"]?.post).toMatchObject({ requestBody: { required: true } });
      for (const path of ["/bridge/evidence", "/bridge/hooks/acs/v0.1", "/bridge/hooks/codex/v1", "/bridge/hooks/session/v1"]) {
        expect(paths[path]?.post, path).toMatchObject({ security: [{ leaseToken: [] }] });
      }
    }
  });
});
