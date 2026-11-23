import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { loadNativeCommandHooks, trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { workspaceNativeHooks } from "../src/extensions/nativeHookRuntime.js";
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
