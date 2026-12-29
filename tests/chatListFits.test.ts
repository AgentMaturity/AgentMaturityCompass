import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import "./helpers/mockFence.js";
import { matchesToolSelection } from "../src/agent/agentToolset.js";
import { nativeTaskTools } from "../src/studio/nativeTaskTools.js";
import type { NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";
import { loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { folder, removeFolders, sign } from "./helpers/aiRules.js";
import { agentCall, OWNER_ONE } from "./helpers/agentCall.js";
import { starterToolsText } from "../src/setup/startingRules.js";
import { listOfChat, listFits, onlyQuestionsDiffer, rulesCopyPath } from "../src/toolhub/listFits.js";
import { toolsConfigSchema, type ToolsConfig } from "../src/toolhub/toolsSchema.js";
import { sha256Hex } from "../src/utils/hash.js";

const read = (text: string): ToolsConfig => toolsConfigSchema.parse(YAML.parse(text));
const before = starterToolsText({ hide: true }), after = starterToolsText({ hide: true, looking: true });

test("only command rules can move while a chat is open", () => {
  const old = read(before), now = read(after);
  expect(onlyQuestionsDiffer(old, now)).toBe(true);
  expect(onlyQuestionsDiffer(now, old)).toBe(true);
  expect(onlyQuestionsDiffer(now, read(starterToolsText({ looking: true })))).toBe(false);
  expect(onlyQuestionsDiffer(now, read(starterToolsText({ hide: true, looking: true, look: true })))).toBe(false);
  const stricter = read(after), bash = stricter.tools.allowedTools.find(tool => tool.name === "bash")!;
  bash.questions = { ...bash.questions, always: ["npm test"] };
  expect(onlyQuestionsDiffer(now, stricter)).toBe(true);
  expect(onlyQuestionsDiffer(stricter, now)).toBe(false);
  bash.nativeSandbox!.egress = { allowHosts: ["example.com"] };
  expect(onlyQuestionsDiffer(now, stricter)).toBe(true);
  bash.questions = now.tools.allowedTools.find(tool => tool.name === "bash")!.questions;
  expect(onlyQuestionsDiffer(stricter, now)).toBe(false);
});

test("the starting copy must be a regular file with the exact bytes for this chat", () => {
  const dir = mkdtempSync(join(tmpdir(), "amc-pinned-")), pinned = sha256Hex(before), path = rulesCopyPath(dir, pinned);
  const snapshot = { signatureValid: true, signatureExists: true, reason: null, digestSha256: sha256Hex(after), config: read(after) };
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, after);
    expect(listFits(dir, pinned, snapshot)).toBe(false);
    writeFileSync(path + ".other", before);
    symlinkSync(path + ".other", path + ".link");
    renameSync(path + ".link", path);
    expect(listFits(dir, pinned, snapshot)).toBe(false);
    renameSync(path + ".other", path);
    expect(listFits(dir, pinned, snapshot)).toBe(true);
    expect(listFits(dir, pinned, { ...snapshot, signatureValid: false })).toBe(false);
    writeFileSync(path, after);
    expect(listFits(dir, pinned, snapshot)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

beforeEach(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "list-fits"); });
afterEach(() => { removeFolders(); vi.unstubAllEnvs(); });

function pinnedChat(workspace: string) {
  const toolsDigest = loadVerifiedToolsConfigSnapshot(workspace).digestSha256!;
  const task = { tools: "workspace", toolsDigest, toolNames: ["fs.read"] } as NativeTaskDescriptor;
  const open = () => nativeTaskTools({ workspace, amcHome: undefined, unconfinedShell: false, validationConfig: undefined });
  const page = open();
  return {
    continued(expected: boolean) {
      const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
      expect(matchesToolSelection(workspace, snapshot, toolsDigest, ["fs.read"])).toBe(expected);
      expect(listOfChat(workspace, toolsDigest)).toBe(expected ? snapshot.digestSha256 : toolsDigest);
      for (const current of [page, open()]) {
        if (expected) expect(() => current.assertToolPin(task)).not.toThrow();
        else expect(() => current.assertToolPin(task)).toThrow("The tools have changed.");
      }
    }
  };
}

test.each([true, false])("the page and terminal accept another closed name and stop when it opens (commands %s)", async commands => {
  const dir = folder(commands ? read(after) : undefined), first = pinnedChat(dir);
  await sign(dir, { closed: { name: "customers.csv", on: true } });
  first.continued(true);
  const second = pinnedChat(dir);
  await sign(dir, { closed: { name: "customers.csv", on: false } });
  second.continued(false);
});

test("removing a tool stops the chat even when its remaining names are available", async () => {
  const dir = folder(), chat = pinnedChat(dir);
  await sign(dir, { names: ["delegate"], on: false });
  chat.continued(false);
});

test("a new environment name stops an open page chat", async () => {
  const dir = folder(read(after)), chat = pinnedChat(dir);
  await sign(dir, { limits: { name: "DATABASE_URL", on: true } });
  chat.continued(false);
});

test("a pending change cannot write a file closed while the person was reading", async () => {
  const workspace = folder(), name = "customers.csv";
  const result = await agentCall({ workspace, tool: "fs.write", args: { path: name, content: "changed" }, voters: [OWNER_ONE],
    answerWith: async () => { await sign(workspace, { closed: { name, on: true } }); } });
  expect(result.asked).toEqual(["fs.write"]);
  expect(result.outcome).not.toBe("OK");
  expect(existsSync(join(workspace, name))).toBe(false);
});

test.each(["all", "selected", "setup", "regulated", "web_search", "tool_search"])("a copy checks the tools of the original chat (%s)", async kind => {
  const workspace = folder(), tools = nativeTaskTools({ workspace, amcHome: undefined, unconfinedShell: false, validationConfig: undefined });
  const actor = { principalId: "session:LOCAL_USER:reader", agentId: "default", demo: false };
  const original = tools.toolsNow(actor), names = original.toolNames!;
  await sign(workspace, { closed: { name: "customers.csv", on: true } });
  expect(names.length).toBeGreaterThan(1);
  const had = kind.endsWith("_search") ? [kind] : kind === "selected" ? names.slice(0, 1) : names;
  if (kind === "regulated") mkdirSync(join(workspace, "amc-control-plans", "regulated-starter"), { recursive: true });
  const task = { ...original, ...(kind === "setup" && { setup: { name: "desk", fingerprint: "a".repeat(64) } }) } as NativeTaskDescriptor;
  expect(tools.hadAll(actor, task, had)).toBe(kind === "all");
});

test("a copy can take today's tools only with the whole earlier list for this person", async () => {
  const workspace = folder(), actor = { principalId: "session:LOCAL_USER:owner", agentId: "default", demo: false };
  const page = nativeTaskTools({ workspace, amcHome: undefined, unconfinedShell: false, validationConfig: undefined });
  const original = page.toolsNow(actor), had = original.toolNames!;
  expect(had).toContain("fs.read");
  const task = { ...actor, ...original, tools: "workspace" } as NativeTaskDescriptor;
  await sign(workspace, { names: ["delegate"], on: false });
  expect(page.hadAll(actor, task, had)).toBe(true);
  expect(page.hadAll(actor, task, had.filter(name => name !== "fs.read"))).toBe(false);
  expect(page.hadAll(actor, task, [])).toBe(false);
  expect(page.hadAll(actor, task, ["web_search"])).toBe(false);
  expect(page.hadAll(actor, { ...task, toolsDigest: "a".repeat(64) }, had)).toBe(false);
  expect(page.hadAll(actor, { ...task, detached: true }, had)).toBe(false);
});
