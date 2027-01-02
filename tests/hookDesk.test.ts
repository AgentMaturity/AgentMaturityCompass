/** What the page Hooks says about a folder: one state with its own words, every hook as a sentence, and what is different since somebody trusted it. */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { readHooks } from "../src/extensions/hookDesk.js";
import { planHookSwitch } from "../src/extensions/hookSwitch.js";
import { toolFor } from "../src/extensions/hookTry.js";
import { hookSentence } from "../src/extensions/hookWords.js";
import { trustNativeCommandHooks, untrustNativeCommandHooks, type NativeCommandHookEvent } from "../src/extensions/nativeCommandHookConfig.js";
import { HOOKS_COUNT } from "../src/extensions/whenItCounts.js";
import { installLayer, layer, removeLayer, newLayerDir } from "./helpers/managedLayer.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

let base: string, folder: string, home: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-hook-desk-")));
  folder = join(base, "ws"); home = join(base, "home");
  mkdirSync(join(folder, ".amc", "hooks"), { recursive: true }); mkdirSync(home);
  vi.stubEnv("AMC_HOME", home);
});
afterEach(() => { removeLayer(); vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

const GUARD = "// one\nprocess.exit(0);\n";
function write(more: Record<string, unknown> = {}, script = GUARD): void {
  writeFileSync(join(folder, ".amc", "hooks", "guard.js"), script);
  writeFileSync(join(folder, ".amc", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "fs.write", hooks: [{ type: "command", command: "node .amc/hooks/guard.js", ...more }] }] } }, null, 2));
}
const trustIt = (): void => { trustNativeCommandHooks(folder, readHooks(folder).mark!); };

describe("a hook as a sentence", () => {
  it("says when it runs, which program, and whether it may refuse", () => {
    const say = (event: NativeCommandHookEvent, matcher = ""): string => hookSentence({ event, matcher, argv: ["node", ".amc/hooks/guard.js"] });
    expect(say("PreToolUse", "fs.write")).toBe("Before the AI writes a file, AMC runs guard.js. It may refuse.");
    expect(say("PreToolUse", "fs.write|fs.edit|bash")).toBe("Before the AI writes a file, changes a file or runs a command, AMC runs guard.js. It may refuse.");
    expect(say("PostToolUse", "mcp_*")).toBe("After the AI uses a tool whose name begins with mcp_, AMC runs guard.js. It cannot refuse.");
    expect(say("PreToolUse", "*")).toBe("Before the AI uses a tool, AMC runs guard.js. It may refuse.");
    expect(say("UserPromptSubmit")).toBe("Before your words go to the AI, AMC runs guard.js. It may refuse.");
    expect(say("SubagentStart", "reader")).toBe("When a helper starts, AMC runs guard.js. It only watches. Only for reader.");
    expect(say("Stop", "bash")).toBe("When the AI has answered, AMC runs guard.js. It only watches.");
    expect(say("PermissionRequest", "bash")).toBe("When AMC checks whether a person has to say yes, it runs guard.js. It may refuse, or ask a person. Only when the AI runs a command.");
  });

  it("finds a tool that the hook listens to, for a try", () => {
    expect([toolFor("fs.write|bash"), toolFor("bash"), toolFor(""), toolFor("web_*"), toolFor("mcp_mail_*")]).toEqual(["fs.write", "bash", "fs.write", expect.stringMatching(/^web_/), "mcp_mail_example"]);
  });
});

describe("the state", () => {
  it("has words of its own for every reason that hooks do not run", () => {
    const seen: [string, string][] = [];
    const look = (): string => { const { state, why } = readHooks(folder); seen.push([state, why]); return state; };
    trustFolderForTest(folder);
    expect(look()).toBe("none");
    write(); expect(look()).toBe("waiting");
    trustIt(); expect(look()).toBe("works");
    write({}, "process.exit(2);\n"); expect(look()).toBe("changed");
    writeFileSync(join(folder, ".amc", "hooks.json"), "{"); expect(look()).toBe("invalid");
    unlinkSync(join(folder, ".amc", "hooks.json")); expect(look()).toBe("gone");
    untrustNativeCommandHooks(folder); expect(look()).toBe("none");
    write(); expect(look()).toBe("waiting");
    installLayer({ extensions: { workspaceCommandHooks: false } }); expect(look()).toBe("turned-off");
    expect(new Set(seen.map(([, why]) => why)).size).toBe(new Set(seen.map(([state]) => state)).size);
    expect(seen.find(([state]) => state === "invalid")![1]).toContain("hooks.json is not valid JSON");
  });

  it("tells a folder that nobody trusted apart from hooks that nobody looked at", () => {
    write();
    expect(readHooks(folder)).toMatchObject({ state: "folder-not-trusted", why: expect.stringContaining("amc trust workspace"), trustedBefore: false });
    trustFolderForTest(folder);
    expect(readHooks(folder).state).toBe("waiting");
  });

  it("shows the hooks of the organisation, locked, and says when they cannot run", () => {
    const place = newLayerDir(), program = join(dirname(place), "org-guard");
    writeFileSync(program, "#!/bin/sh\nexit 0\n"); chmodSync(program, 0o755);
    installLayer({ requiredHooks: { PreToolUse: [{ matcher: "bash", command: program }] } });
    const { state, organisation } = readHooks(folder);
    expect([state, organisation]).toEqual(["none", { label: expect.stringContaining("acme-eng"), works: true, why: "Only your organisation can change these.",
      hooks: [expect.objectContaining({ sentence: "Before the AI runs a command, AMC runs org-guard. It may refuse.", file: null })] }]);
    layer.foreignUid = true;
    expect(readHooks(folder).organisation?.works ?? false).toBe(false);
    layer.foreignUid = false;
  });
});

describe("a switch", () => {
  it("keeps the hook, its number and the trust, and says how many run", () => {
    trustFolderForTest(folder); write();
    writeFileSync(join(folder, ".amc", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "node .amc/hooks/guard.js" }, { type: "command", command: "node .amc/hooks/guard.js", why: "Second." }] }] } }));
    trustIt();
    planHookSwitch(folder, { event: "PreToolUse", index: 1 }, true).run();
    const { state, hooks } = readHooks(folder);
    expect([state, hooks.map(({ id, off, notes }) => [id, off, notes.length])]).toEqual(["works", [["PreToolUse:1", true, 0], ["PreToolUse:2", false, 1]]]);
    planHookSwitch(folder, "all", true).run();
    expect(readHooks(folder)).toMatchObject({ state: "off", allOff: true, trustedBefore: true, counts: HOOKS_COUNT });
    planHookSwitch(folder, "all", false).run();
    expect(readHooks(folder).hooks.map(({ off }) => off)).toEqual([true, false]);
  });
});

describe("what somebody reads before a decision", () => {
  it("shows every file whole, and names the ones it does not show", () => {
    trustFolderForTest(folder); write({ why: "Keeps letters away." });
    writeFileSync(join(folder, ".amc", "hooks", "picture.bin"), Buffer.from([0, 1, 2]));
    writeFileSync(join(folder, ".amc", "hooks", ".env"), "WORD=somebody");
    const { files, hooks } = readHooks(folder);
    expect(Object.fromEntries(files.map(({ path, text }) => [path, text]))).toEqual({ ".amc/hooks.json": expect.stringContaining("guard.js"), ".amc/hooks/guard.js": GUARD, ".amc/hooks/picture.bin": null, ".amc/hooks/.env": null });
    expect(hooks).toEqual([expect.objectContaining({ id: "PreToolUse:1", file: ".amc/hooks/guard.js", seconds: 10, mayRefuse: true, notes: [{ name: "why", text: "Keeps letters away." }] })]);
  });

  it("says line by line what is different, and keeps the texts for this user only", () => {
    trustFolderForTest(folder); write();
    writeFileSync(join(folder, ".amc", "hooks", "old.js"), "gone\n");
    const key = `ghp_${"a1B2c3D4e5".repeat(4)}`.slice(0, 40);
    writeFileSync(join(folder, ".amc", "hooks", "key.js"), `const key = "${key}";\n`);
    trustIt();
    expect(readHooks(folder).changed).toBeNull();
    write({}, "// one\nprocess.exit(2);\n");
    unlinkSync(join(folder, ".amc", "hooks", "old.js"));
    writeFileSync(join(folder, ".amc", "hooks", "new.js"), "fresh\n");
    writeFileSync(join(folder, ".amc", "hooks", "key.js"), "nothing\n");
    const { changed } = readHooks(folder), diff = (name: string): string | null => changed!.files.find(({ path }) => path.endsWith(name))!.diff;
    expect(changed!.kept).toBe(true);
    expect(diff("guard.js")).toMatch(/-process\.exit\(0\);\n\+process\.exit\(2\);/);
    expect([diff("old.js"), diff("new.js"), diff("key.js")]).toEqual([expect.stringContaining("-gone"), expect.stringContaining("+fresh"), null]);
    const kept = join(home, "state", "hooks-trusted"), file = readdirSync(kept).find(name => name.endsWith(".texts.json"))!;
    expect(statSync(join(kept, file)).mode & 0o777).toBe(0o600);
    // A trust from before AMC kept texts still names the files.
    unlinkSync(join(kept, file));
    expect(readHooks(folder).changed).toEqual({ kept: false, files: expect.arrayContaining([{ path: ".amc/hooks/guard.js", diff: null }, { path: ".amc/hooks/old.js", diff: null }]) });
  });
});
