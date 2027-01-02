import { findAi } from "../src/cli/ask/askAi.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerWithKeyInEnv, resolveChatSetup, workspaceModelFamilies, type ChatSetupDeps } from "../src/setup/nativeChatSetup.js";
import { choiceLabel, companyNamed, inspectNativeFirstUse } from "../src/setup/nativeFirstUseGuide.js";
import type { NativeFirstUseGuide } from "../src/setup/nativeFirstUseGuide.js";

const guide = (status: NativeFirstUseGuide["status"], ref: string | null = null) => ({ status, credential: ref === null ? null : { ref } } as unknown as NativeFirstUseGuide);

function deps(over: Partial<ChatSetupDeps> & { answers?: string[] } = {}) {
  const answers = [...(over.answers ?? [])];
  const asked: string[] = [];
  const lines: string[] = [];
  const base: ChatSetupDeps = {
    env: {}, log: (line) => lines.push(line),
    ask: async (message) => { asked.push(message); return answers.shift() ?? null; },
    askSecret: vi.fn(async () => "sk-test-value-not-shown"),
    inspect: vi.fn(async () => guide("ready")),
    storeCredential: vi.fn(async () => "/home/x/.credentials.yaml"),
    modelFamilies: () => ["claude-*"]
  };
  return { deps: { ...base, ...over }, asked, lines };
}

const roots: string[] = [];
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }); });

describe("chat setup never dead-ends on provider, model or key", () => {
  it("offers the provider whose key is in the environment as the default answer", async () => {
    expect(providerWithKeyInEnv({ ANTHROPIC_API_KEY: "x" })).toEqual({ provider: "anthropic", ref: "ANTHROPIC_API_KEY" });
    expect(providerWithKeyInEnv({ ANTHROPIC_API_KEY: "  " })).toBeNull();
    const t = deps({ env: { ANTHROPIC_API_KEY: "x" }, answers: ["", "claude-test-model"] });
    const result = await resolveChatSetup({ workspace: "/ws" }, t.deps);
    expect(t.asked[0]).toBe("AI company or local AI [anthropic, ANTHROPIC_API_KEY is set]: ");
    expect(result?.provider).toBe("anthropic");
    expect(t.asked[1]).toContain("this folder expects claude-* for anthropic");
    expect(result?.model).toBe("claude-test-model");
  });

  it("keeps the plain question when no key is set, and skips the model for stub", async () => {
    const t = deps({ answers: ["stub"] });
    const result = await resolveChatSetup({ workspace: "/ws" }, t.deps);
    expect(t.asked).toEqual(["AI company or local AI: "]);
    expect(result?.provider).toBe("stub");
  });

  it("asks for a missing key masked, stores it, and continues with a fresh check", async () => {
    const inspect = vi.fn().mockResolvedValueOnce(guide("needs-credential", "ANTHROPIC_API_KEY")).mockResolvedValueOnce(guide("ready"));
    const t = deps({ inspect });
    const result = await resolveChatSetup({ workspace: "/ws", provider: "anthropic", model: "claude-x" }, t.deps);
    expect(t.deps.askSecret).toHaveBeenCalledWith("ANTHROPIC_API_KEY");
    expect(t.deps.storeCredential).toHaveBeenCalledWith(expect.objectContaining({ ref: "ANTHROPIC_API_KEY", value: "sk-test-value-not-shown" }));
    expect(result?.guide.status).toBe("ready");
    expect(t.lines.join("\n")).not.toContain("sk-test-value-not-shown");
  });

  it("stops without storing when the key question is left empty or cancelled", async () => {
    const t = deps({ inspect: vi.fn(async () => guide("needs-credential", "OPENAI_API_KEY")), askSecret: vi.fn(async () => "") });
    const result = await resolveChatSetup({ workspace: "/ws", provider: "openai", model: "gpt-x" }, t.deps);
    expect(result?.guide.status).toBe("needs-credential");
    expect(t.deps.storeCredential).not.toHaveBeenCalled();
    const cancelled = deps({ inspect: vi.fn(async () => guide("needs-credential", "OPENAI_API_KEY")), askSecret: vi.fn(async () => null) });
    await expect(resolveChatSetup({ workspace: "/ws", provider: "openai", model: "gpt-x" }, cancelled.deps)).resolves.toBeNull();
    await expect(resolveChatSetup({ workspace: "/ws" }, deps().deps)).resolves.toBeNull();
  });

  it("begins with the person's usual AI and asks nothing, and a flag wins", async () => {
    const usual = async () => [{ provider: "anthropic", model: "claude-x", name: "Claude" }, { provider: "openai", model: "gpt-x", name: "OpenAI" }];
    const t = deps({ usual, env: { OPENAI_API_KEY: "x" } });
    expect(await resolveChatSetup({ workspace: "/ws" }, t.deps)).toMatchObject({ provider: "anthropic", model: "claude-x" });
    expect([t.asked, t.lines]).toEqual([[], ["Claude answers (claude-x). It is your usual AI."]]);
    const flag = deps({ usual });
    expect(await resolveChatSetup({ workspace: "/ws", provider: "openai", model: "gpt-y" }, flag.deps)).toMatchObject({ provider: "openai", model: "gpt-y" });
    expect(flag.lines).toEqual([]);
  });

  it("passes over an AI that cannot answer here, and says why", async () => {
    const usual = async () => [{ provider: "chatgpt", model: "m", name: "ChatGPT" }, { provider: "xai", model: "m", name: "Grok", refused: true },
      { provider: "anthropic", model: "claude-x", name: "Claude" }, { provider: "openai", model: "gpt-x", name: "OpenAI" }];
    const inspect = vi.fn(async ({ provider }: { provider?: string }) => guide(provider === "anthropic" ? "needs-credential" : "ready"));
    const t = deps({ usual, inspect });
    expect(await resolveChatSetup({ workspace: "/ws" }, t.deps)).toMatchObject({ provider: "openai", model: "gpt-x" });
    expect(t.lines).toEqual(["ChatGPT answers only in the browser. The rules here do not allow Grok. AMC has no key for Claude here. OpenAI answers (gpt-x). It is the next one in your order."]);
    expect(inspect).not.toHaveBeenCalledWith(expect.objectContaining({ provider: "xai" }));
    expect(t.deps.askSecret).not.toHaveBeenCalled();
  });

  it("never gives an old chat to the usual AI by itself", async () => {
    const t = deps({ usual: async () => [{ provider: "anthropic", model: "claude-x", name: "Claude" }], answers: ["stub"] });
    expect(await resolveChatSetup({ workspace: "/ws", session: "old" }, t.deps)).toMatchObject({ provider: "stub" });
    expect(t.asked).toEqual(["AI company or local AI: "]);
  });

  it("reads model families from the workspace taxonomy (its default when the file is absent)", () => {
    const ws = mkdtempSync(join(tmpdir(), "amc-chat-setup-"));
    roots.push(ws);
    expect(workspaceModelFamilies(ws, "anthropic")).toEqual(["claude-*"]);
    expect(workspaceModelFamilies(ws, "lmstudio")).toContain("local-*");
    expect(workspaceModelFamilies(ws, "deepseek")).toEqual([]);
  });

  it("names the llama.cpp server once", () => {
    expect(choiceLabel("llamacpp")).not.toMatch(/server server/);
    expect(choiceLabel("llamacpp")).toContain("llama.cpp server");
  });
});

it.each([["LM-Studio", "lmstudio"], ["lm_studio", "lmstudio"], ["llama cpp", "llamacpp"], ["gtp", null]])("recognises the company name %s", (typed, expected) => {
  expect(companyNamed(typed!)).toBe(expected);
});

it("an unknown company asks for a choice even when the usual AI can answer", async () => {
  const usual = vi.fn(async () => [{ provider: "ollama", model: "local", name: "Local" }]);
  const choose = vi.fn(async () => ({ provider: "ollama", model: "chosen" }));
  const t = deps({ usual, choose });
  const result = await resolveChatSetup({ workspace: "/ws", provider: "gtp", model: "old" }, t.deps);
  expect(t.lines[0]).toContain('AMC does not know the company "gtp"');
  expect(choose).toHaveBeenCalledExactlyOnceWith({ workspace: "/ws", provider: undefined, model: undefined }, true);
  expect(usual).not.toHaveBeenCalled();
  expect(result).toMatchObject({ provider: "ollama", model: "chosen" });
});

it("without a chooser the guide and amc ask name the unknown company", async () => {
  const t = deps({ inspect: inspectNativeFirstUse });
  const given = { workspace: process.cwd(), agentId: "default", provider: "gtp" };
  await expect(resolveChatSetup(given, t.deps)).resolves.toMatchObject({ provider: "gtp", guide: { code: "PROVIDER_UNSUPPORTED" } });
  await expect(findAi(given, t.deps)).rejects.toThrow('AMC does not know the AI company "gtp"');
  expect(t.asked).toEqual([]);
});
