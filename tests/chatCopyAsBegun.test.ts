import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { chatApprovalMode } from "../src/setup/nativeChatDefaults.js";
import { saveChatSettings, withChatSettings } from "../src/setup/nativeChatInput.js";
import { openingOf } from "../src/setup/nativeChatOpening.js";

const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-copy-as-begun-")));
afterEach(() => { rmSync(workspace, { recursive: true, force: true }); });

test.each([undefined, "ollama", "anthropic"])("a copy that --continue makes keeps the tools and the question before each change (%s)", provider => {
  saveChatSettings(workspace, "open", { provider: "ollama", model: "small", tools: "workspace", onlyTools: "fs.read,fs.write", maxSteps: "7", maxTokens: "768", commandMinutes: "2", commandOutputKb: "32" });
  const { options, saved } = openingOf({ workspace, forkFrom: "open", asBegun: true, ...(provider === undefined ? {} : { provider }) }, workspace);
  // The tools of the chat are no choice that the person typed, so the usual question before a change comes with them.
  expect(options.tools).toBeUndefined();
  expect(chatApprovalMode(withChatSettings(options, saved!), { tools: saved!.tools!, asksBeforeEffects: false })).toBe("default");
  expect(saved).toMatchObject({ tools: "workspace", onlyTools: "fs.read,fs.write" });
  expect(saved).toMatchObject({ maxSteps: "7", commandMinutes: "2", commandOutputKb: "32" });
  expect(saved!.maxTokens).toBe(provider === "anthropic" ? undefined : "768");
  if (provider === "anthropic") expect(saved).not.toHaveProperty("model");
});
test("a copy that the person asks for by its number begins like a new chat", () => {
  saveChatSettings(workspace, "open", { provider: "ollama", model: "small", tools: "none" });
  expect(openingOf({ workspace, forkFrom: "open" }, workspace).saved).toBeNull();
  expect(openingOf({ workspace, forkFrom: "open", asBegun: true }, workspace).saved?.tools).toBe("none");
});
