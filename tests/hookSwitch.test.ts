/** The words `off` and `allOff` in the hooks file: what still runs, and that nobody switches a guard off by writing them there. */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { planHookSwitch } from "../src/extensions/hookSwitch.js";
import { withJsonWord } from "../src/extensions/jsonWord.js";
import { loadNativeCommandHooks, trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { workspaceNativeHooks } from "../src/extensions/nativeHookRuntime.js";
import { folderGatedContent } from "../src/security/folderTrustPrompt.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { installLayer, newLayerDir, removeLayer } from "./helpers/managedLayer.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

vi.setConfig({ testTimeout: 60_000 });
let base: string, folder: string;
const file = (): string => join(folder, ".amc", "hooks.json");
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-hook-switch-")));
  folder = join(base, "ws");
  mkdirSync(join(folder, ".amc", "hooks"), { recursive: true });
  vi.stubEnv("AMC_HOME", join(base, "home"));
  trustFolderForTest(folder);
  for (const name of ["one", "two"]) writeFileSync(join(folder, ".amc", "hooks", `${name}.js`), `console.error("${name} says no"); process.exit(2);`);
  writeFileSync(file(), JSON.stringify({ hooks: { PreToolUse: [
    { matcher: "bash", hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/one.js"], why: "First." }] },
    { matcher: "bash", hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/two.js"] }] }] } }, null, 4) + "\n");
  trustNow();
});
afterEach(() => { removeLayer(); vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

function trustNow(): void {
  const load = loadNativeCommandHooks(folder);
  if (load.status !== "untrusted") throw new Error(`fixture: ${load.status}`);
  trustNativeCommandHooks(folder, load.mark);
}
/** What a command of the AI is told, or undefined when every hook lets it through. */
async function refusal(): Promise<string | undefined> {
  const call = { token: "t", callId: "c", rootCallId: "c", name: "bash", agentId: "a", workspace: folder, actionClass: "WRITE_LOW", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", arguments: { command: "ls" }, parentToken: null } as ToolExecution;
  const hooks = workspaceNativeHooks(folder, () => "s");
  await hooks?.prepare(call);
  return hooks?.guard(call);
}
const one = (off: boolean): void => { planHookSwitch(folder, { event: "PreToolUse", index: 1 }, off).run(); };

it("one off: the other still refuses under its own number, and on again takes the word out", async () => {
  const before = readFileSync(file(), "utf8");
  expect(await refusal()).toContain("one says no");
  one(true);
  expect(await refusal()).toMatch(/#2.*two says no/);
  expect(loadNativeCommandHooks(folder)).toMatchObject({ status: "trusted", handlers: [{ index: 2 }], off: [{ index: 1, controlNote: { why: "First." } }] });
  expect(JSON.stringify(loadNativeCommandHooks(folder))).not.toContain('"off":true');
  one(false);
  expect([readFileSync(file(), "utf8"), await refusal()]).toEqual([before, expect.stringContaining("one says no")]);
});

it("changes one word and leaves the rest as it was written", () => {
  const text = '{ "hooks": {"Stop": [ {"hooks":[{"type":"command", "command":"a \\"}] b"}, 5]} ] },\n  "x": [] }\n', way = ["hooks", "Stop", 0, "hooks", 0];
  const off = withJsonWord(text, way, "off", true);
  expect(off).toBe(text.replace('b"}', 'b", "off": true}'));
  expect(withJsonWord(off, way, "off", false)).toBe(text);
  expect(withJsonWord(text, [], "allOff", true)).toBe(text.replace('"x": []', '"x": [],\n  "allOff": true'));
  expect(withJsonWord('{ "off": true, "x": 1 }', [], "off", false)).toBe('{ "x": 1 }');
  expect(JSON.parse(withJsonWord('{ "off": false, "x": 1 }', [], "off", true))).toEqual({ off: true, x: 1 });
});

it("all off: every reader sees no hooks, and the question about the folder still names the file", async () => {
  planHookSwitch(folder, "all", true).run();
  expect(await refusal()).toBeUndefined();
  expect(loadNativeCommandHooks(folder)).toMatchObject({ status: "absent", paused: { allOff: true, off: [{ index: 1 }, { index: 2 }] } });
  expect(folderGatedContent(folder).lines).toContain("hooks file .amc/hooks.json");
  unlinkSync(file());
  expect(await refusal()).toContain("is missing");
});

it("a word written by hand switches nothing off: the file is one that nobody trusts, and every call is refused", async () => {
  const text = JSON.parse(readFileSync(file(), "utf8")) as { hooks: { PreToolUse: { hooks: object[] }[] } };
  writeFileSync(file(), JSON.stringify({ ...text, allOff: true }));
  expect([loadNativeCommandHooks(folder).status, await refusal()]).toEqual(["untrusted", expect.stringContaining("changed since this machine trusted it")]);
  text.hooks.PreToolUse[0]!.hooks[0] = { ...text.hooks.PreToolUse[0]!.hooks[0], off: true };
  writeFileSync(file(), JSON.stringify(text));
  expect(loadNativeCommandHooks(folder).status).toBe("untrusted");
  expect(() => planHookSwitch(folder, "all", true)).toThrow("Look at the file first.");
});

it("a hook that is switched off needs no program, and one without a program is not switched on", async () => {
  one(true);
  unlinkSync(join(folder, ".amc", "hooks", "one.js"));
  trustNow();
  expect(await refusal()).toContain("two says no");
  expect(() => planHookSwitch(folder, { event: "PreToolUse", index: 1 }, false)).toThrow("must be an existing regular file");
  expect(loadNativeCommandHooks(folder).status).toBe("trusted");
});

it("a hook that the organisation requires stays on", async () => {
  const program = join(dirname(newLayerDir()), "org-guard");
  writeFileSync(program, '#!/bin/sh\ncat >/dev/null; echo "org says no" >&2; exit 2\n'); chmodSync(program, 0o755);
  installLayer({ requiredHooks: { PreToolUse: [{ command: program }] } });
  planHookSwitch(folder, "all", true).run();
  expect(await refusal()).toContain("org says no");
});
