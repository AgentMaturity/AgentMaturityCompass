import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { existsSync } from "node:fs";
import { loadNativeCommandHooks, NATIVE_COMMAND_HOOK_EVENTS, trustNativeCommandHooks, type NativeCommandHookEvent } from "../src/extensions/nativeCommandHookConfig.js";
import { workspaceNativeHooks, type NativeHookRuntime } from "../src/extensions/nativeHookRuntime.js";
import { denyPromptByCommandHooks } from "../src/extensions/nativeCommandHooks.js";
import { installLayer, removeLayer } from "./helpers/managedLayer.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

/** HP-28 under the organisation floor (HP-22): `extensions.workspaceCommandHooks: false` runs none of the new events either. */
const dirs: string[] = [];
afterEach(() => { removeLayer(); vi.unstubAllEnvs(); });
afterAll(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe("HP-28 events under extensions.workspaceCommandHooks false", () => {
  it("composes no PermissionRequest, SessionStart or SubagentStart hook; with the switch on they run", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp28-floor-")));
    const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp28-floor-home-")));
    dirs.push(root, home);
    vi.stubEnv("AMC_HOME", home);
    mkdirSync(join(root, ".amc", "hooks"), { recursive: true });
    trustFolderForTest(root);
    writeFileSync(join(root, ".amc", "hooks", "log.js"),
      "require('fs').appendFileSync(require('path').join(process.env.AMC_WORKSPACE,'seen.txt'), process.env.AMC_HOOK_EVENT+'\\n')");
    const handler = [{ hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/log.js"] }] }];
    writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: { PermissionRequest: handler, SessionStart: handler, SubagentStart: handler } }));
    const load = loadNativeCommandHooks(root);
    if (load.status !== "untrusted") throw new Error("fixture");
    trustNativeCommandHooks(root, load.mark);
    const call = { token: "t", callId: "c", rootCallId: "c", name: "bash", agentId: "a", workspace: root, actionClass: "WRITE_LOW" as const,
      requestedMode: "EXECUTE" as const, effectiveMode: "EXECUTE" as const, arguments: {}, parentToken: null };
    installLayer({ extensions: { workspaceCommandHooks: false } });
    expect(workspaceNativeHooks(root, () => "s")).toBeUndefined();
    installLayer({ extensions: { workspaceCommandHooks: true } });
    const hooks = workspaceNativeHooks(root, () => "s");
    expect(await hooks?.permissionRequest?.(call, true)).toBeNull();
    await hooks?.fire?.("SessionStart", "startup", {});
    await hooks?.fire?.("SubagentStart", "", {});
    expect(readFileSync(join(root, "seen.txt"), "utf8").trim().split("\n")).toEqual(["PermissionRequest", "SessionStart", "SubagentStart"]);
  });
});

/**
 * Every event, through every path that runs a folder hook (the composed runtime and the prompt check): an untrusted
 * folder and a floor with workspaceCommandHooks false run none of them. Each handler would write a marker file.
 */
function everyEventWorkspace(trustFolder = true): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp28-every-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp28-every-home-")));
  dirs.push(root, home);
  vi.stubEnv("AMC_HOME", home);
  mkdirSync(join(root, ".amc", "hooks"), { recursive: true });
  if (trustFolder) trustFolderForTest(root); // the hooks file below is accepted by digest either way
  writeFileSync(join(root, ".amc", "hooks", "mark.js"),
    "require('fs').appendFileSync(require('path').join(process.env.AMC_WORKSPACE,'ran.txt'), process.env.AMC_HOOK_EVENT+'\\n')");
  const handler = [{ hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/mark.js"] }] }];
  writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: Object.fromEntries(NATIVE_COMMAND_HOOK_EVENTS.map(event => [event, handler])) }));
  const load = loadNativeCommandHooks(root);
  if (load.status !== "untrusted") throw new Error("fixture");
  trustNativeCommandHooks(root, load.mark);
  return root;
}
async function driveEvery(root: string, hooks: NativeHookRuntime | undefined): Promise<void> {
  const call = { token: "t", callId: "c", rootCallId: "c", name: "bash", agentId: "a", workspace: root, actionClass: "WRITE_LOW" as const,
    requestedMode: "EXECUTE" as const, effectiveMode: "EXECUTE" as const, arguments: {}, parentToken: null };
  for (const event of NATIVE_COMMAND_HOOK_EVENTS as readonly NativeCommandHookEvent[]) {
    if (event === "PreToolUse") { await hooks?.prepare(call); continue; }
    if (event === "PermissionRequest") { await hooks?.permissionRequest?.(call, true); continue; }
    if (event === "PostToolUse") { await hooks?.observe({ kind: "tool-end", turn: 1, step: 1, toolName: "bash", callId: "c", ok: true, outputSha256: "0".repeat(64), outputBytes: 0 }); continue; }
    if (event === "Stop") { await hooks?.observe({ kind: "turn-end", turn: 1 }); continue; }
    if (event === "UserPromptSubmit") { await denyPromptByCommandHooks({ workspace: root, prompt: "hello" }); continue; }
    await hooks?.fire?.(event, "", {});
  }
}

describe("no folder hook runs for any event in an untrusted folder or under the floor switch", () => {
  it("the trusted control runs every event (Notification twice: it also follows the PermissionRequest)", async () => {
    const root = everyEventWorkspace();
    await driveEvery(root, workspaceNativeHooks(root, () => "s"));
    expect(readFileSync(join(root, "ran.txt"), "utf8").trim().split("\n").sort()).toEqual([...NATIVE_COMMAND_HOOK_EVENTS, "Notification"].sort());
  });

  it("an untrusted folder runs none", async () => {
    // MUTATION (gate bypass): make loadRunnableCommandHooks skip the folder-trust check and this goes red.
    const root = everyEventWorkspace(false);
    await driveEvery(root, workspaceNativeHooks(root, () => "s"));
    expect(existsSync(join(root, "ran.txt"))).toBe(false);
  });

  it("extensions.workspaceCommandHooks false runs none", async () => {
    const root = everyEventWorkspace();
    installLayer({ extensions: { workspaceCommandHooks: false } });
    await driveEvery(root, workspaceNativeHooks(root, () => "s"));
    expect(existsSync(join(root, "ran.txt"))).toBe(false);
  });
});
