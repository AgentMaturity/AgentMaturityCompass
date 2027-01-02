import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const seam = vi.hoisted(() => ({ prompt: vi.fn(), secret: vi.fn() }));
vi.mock("inquirer", async importOriginal => {
  const real = await importOriginal<typeof import("inquirer")>();
  return { ...real, default: { ...real.default, prompt: seam.prompt } };
});
vi.mock("../src/cli-credentials-commands.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/cli-credentials-commands.js")>()),
  readSecretFromStdinOrPrompt: seam.secret
}));

import { chatSetupDeps } from "../src/setup/nativeChatSetupIo.js";

const roots: string[] = [];
afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }); });

describe("chat setup's terminal side", () => {
  it("asks with inquirer and treats Ctrl-C as a cancelled question", async () => {
    const deps = chatSetupDeps({ log: () => undefined });
    seam.prompt.mockResolvedValueOnce({ answer: "anthropic" });
    await expect(deps.ask("Provider: ")).resolves.toBe("anthropic");
    seam.prompt.mockRejectedValueOnce(new Error("User force closed the prompt"));
    await expect(deps.ask("Provider: ")).resolves.toBeNull();
  });

  it("asks for a key with the masked prompt amc credentials set uses, and stores it 0600 in the chosen file", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-setup-io-")));
    roots.push(root);
    const deps = chatSetupDeps({ log: () => undefined });
    const company = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ data: [] })); // no request leaves this test
    seam.secret.mockResolvedValueOnce("sk-fixture-not-printed");
    await expect(deps.askSecret("ANTHROPIC_API_KEY")).resolves.toBe("sk-fixture-not-printed");
    expect(seam.secret).toHaveBeenCalledExactlyOnceWith("ANTHROPIC_API_KEY", "Your key:");
    const file = join(root, "credentials.yaml");
    const stored = await deps.storeCredential({ ref: "ANTHROPIC_API_KEY", value: "sk-fixture-not-printed", options: { workspace: root, credentialsFile: file } });
    expect(stored).toBe(file);
    expect(company).toHaveBeenCalledTimes(1);
    expect(readFileSync(file, "utf8")).toContain("aes-256-gcm");
    expect(readFileSync(file, "utf8").includes("sk-fixture-not-printed")).toBe(false);
    expect(statSync(file).mode & 0o077).toBe(0);
  });
});

it.each(["order", "newest", "refused", "not listed", "script"])("the model flag uses the available company (%s)", async how => {
  const { resolveChatSetup } = await import("../src/setup/nativeChatSetup.js");
  const { setupDeps } = await import("../src/cli/ask/askSetup.js");
  const start = await import("../src/studio/chatStart.js"), next = await import("../src/studio/chatNext.js");
  const nav = await import("../src/setup/nativeInteractiveNavigation.js"), ais = await import("../src/llm/myAis.js");
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-model-choice-")));
  roots.push(workspace);
  const ai = { provider: "anthropic", model: "claude-first" };
  vi.spyOn(start, "chatStartOf").mockReturnValue(how === "newest" ? null : { ais: [ai] } as ReturnType<typeof start.chatStartOf>);
  vi.spyOn(next, "refusedChatRoutes").mockReturnValue(new Set(how === "refused" ? ["anthropic"] : []));
  const list = vi.spyOn(nav, "listChats").mockReturnValue([{ name: "Yesterday", ai }] as ReturnType<typeof nav.listChats>);
  const models = vi.spyOn(ais, "myAis").mockResolvedValue([{ models: [{ id: how === "not listed" ? "other" : "wanted" }] }] as unknown as Awaited<ReturnType<typeof ais.myAis>>);
  const deps = how === "script" ? setupDeps(vi.fn(), false) : chatSetupDeps({ log: vi.fn() });
  const ask = vi.fn(async () => null);
  const answer = await resolveChatSetup({ workspace, model: "wanted" }, { ...deps, ask, inspect: async () => ({ status: "ready" } as Awaited<ReturnType<typeof deps.inspect>>) });
  if (how === "order" || how === "newest") {
    expect(answer).toMatchObject({ provider: "anthropic", model: "wanted" });
    expect(ask).not.toHaveBeenCalled();
  } else {
    expect(answer).toBeNull();
    expect(ask).toHaveBeenCalledOnce();
  }
  expect(list).toHaveBeenCalledTimes(how === "newest" ? 1 : 0);
  expect(models).toHaveBeenCalledTimes(how === "script" || how === "refused" ? 0 : 1);
});

it.each([["lmstudio", "LM Studio", "1234"], ["ollama", "Ollama", "11434"]] as const)(
  "chat names a silent %s and its address before asking for a model", async (provider, name, port) => {
    const { resolveChatSetup } = await import("../src/setup/nativeChatSetup.js");
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-local-")));
    roots.push(workspace);
    const list = vi.spyOn(await import("../src/llm/myAis.js"), "myAis").mockResolvedValue([
      { provider, name, local: true, models: [], complete: true, silent: true, problem: "No answer.", address: null }
    ]);
    const lines: string[] = [], deps = chatSetupDeps({ log: line => lines.push(line) });
    const answer = await resolveChatSetup({ workspace, provider }, {
      ...deps, ask: async message => { lines.push(message); return "local-small"; },
      inspect: async () => ({ status: "ready" } as Awaited<ReturnType<typeof deps.inspect>>)
    });
    expect(list).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ only: provider }));
    const words = lines.join(" ");
    expect(words).toContain(`${name} does not answer at http://127.0.0.1:${port}.`);
    expect(words).toContain(`Start it, or use amc models address ${provider} <address>`);
    expect(lines.at(-1)).toMatch(/^Model name/);
    expect(answer).toMatchObject({ provider, model: "local-small" });
  }
);

it("chat distinguishes a program at this folder's address from one without a model", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-local-")));
  roots.push(workspace);
  const baseUrl = "http://127.0.0.1:51234";
  vi.spyOn(await import("../src/llm/workspaceAis.js"), "placeOf").mockReturnValue({ own: true, baseUrl, keyName: null });
  const problem = "LM Studio lists no model that can chat.";
  vi.spyOn(await import("../src/llm/myAis.js"), "myAis").mockResolvedValueOnce([]).mockResolvedValueOnce([
    { provider: "lmstudio", name: "LM Studio", local: true, models: [], complete: true, silent: false, problem, address: "127.0.0.1:51234" }
  ]);
  const lines: string[] = [], deps = chatSetupDeps({ log: line => lines.push(line) });
  expect(await deps.choose!({ workspace, provider: "lmstudio" })).toBe("type");
  expect(lines.join(" ")).toContain(`LM Studio does not answer at ${baseUrl}.`);
  lines.length = 0;
  expect(await deps.choose!({ workspace, provider: "lmstudio" })).toBe("type");
  expect(lines).toEqual([problem]);
});

it("the everyday name Claude asks for its missing key before listing models", async () => {
  const { resolveChatSetup } = await import("../src/setup/nativeChatSetup.js");
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-model-key-")));
  roots.push(workspace);
  const lines: string[] = [], deps = chatSetupDeps({ log: line => lines.push(line) });
  const list = vi.spyOn(await import("../src/setup/starterAi.js"), "chooseAi").mockResolvedValue(null);
  vi.spyOn(await import("../src/llm/companyRequest.js"), "placedKey").mockReturnValue(null);
  seam.secret.mockResolvedValueOnce("");
  expect(await resolveChatSetup({ workspace, provider: "claude" }, deps)).toBeNull();
  expect(seam.secret).toHaveBeenCalledWith("ANTHROPIC_API_KEY", "Your key:");
  expect(lines.join(" ")).toMatch(/no key for Claude/);
  expect(list).not.toHaveBeenCalled();
});

it.each([[false, true], [true, false], [true, true]])("ask offers setup questions only at a terminal (person %s, screen %s)", async (person, screen) => {
  const { setupDeps } = await import("../src/cli/ask/askSetup.js");
  const before = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  const log = vi.fn();
  try {
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: screen });
    const deps = setupDeps(line => log(line), person);
    deps.log("Choose an AI.");
    if (person && screen) {
      seam.prompt.mockResolvedValueOnce({ answer: "anthropic" });
      seam.secret.mockResolvedValueOnce("");
      expect(await deps.ask("Company?")).toBe("anthropic");
      expect(await deps.askSecret("ANTHROPIC_API_KEY")).toBe("");
      expect(seam.secret).toHaveBeenCalledWith("ANTHROPIC_API_KEY", "Your key:");
      expect(log).toHaveBeenCalledExactlyOnceWith("Choose an AI.");
    } else {
      expect(await deps.ask("Company?")).toBeNull();
      expect(await deps.askSecret("ANTHROPIC_API_KEY")).toBe("");
      expect(deps.choose).toBeUndefined();
      expect(deps.whose).toBeUndefined();
      expect(seam.prompt).not.toHaveBeenCalled();
      expect(seam.secret).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    }
  } finally {
    if (before) Object.defineProperty(process.stdout, "isTTY", before);
    else Reflect.deleteProperty(process.stdout, "isTTY");
  }
});
