/**
 * HP-22 phase 2: the organisation floor's required hooks. They run in every native session whatever folder trust or
 * `extensions.workspaceCommandHooks` say, can only deny, and their program is rechecked before every run: owned by root,
 * not writable by anyone else, reached through real folders only. The owner check is the managedPaths seam (this test's
 * uid counts as root until `layer.foreignUid` is set); every mode-bit and symbolic-link check runs on real files.
 */
import { chmodSync, readFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { trustFolderForTest } from "./helpers/trustFolder.js";
import { openPersonHooks } from "../src/extensions/personHooks.js";
import { loadNativeCommandHooks, trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { workspaceNativeHooks } from "../src/extensions/nativeHookRuntime.js";
import { denyPromptByCommandHooks } from "../src/extensions/nativeCommandHooks.js";
import { organisationHookSetup } from "../src/extensions/managedRequiredHooks.js";
import { rootOwnedProgramRefusal } from "../src/managed/managedPolicy.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { installLayer, layer, newLayerDir, removeLayer } from "./helpers/managedLayer.js";

// Workspace set-up is slow on a loaded machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const dirs: string[] = [];
let workspace: string;
beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-hooks-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-hooks-home-")));
  dirs.push(workspace, home);
  vi.stubEnv("AMC_HOME", home);
});
afterEach(() => { removeLayer(); vi.unstubAllEnvs(); });
afterAll(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

/** An executable in the organisation folder's parent (a chain the seam treats as root's), writing its event and denying. */
function program(name: string, script: string, mode = 0o755): string {
  if (layer.dir === null) newLayerDir();
  const path = join(dirname(layer.dir!), name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, mode);
  return path;
}
const DENY = 'cat >/dev/null; echo "org guard says no" >&2; exit 2';
const ABSTAIN = "cat >/dev/null; exit 0";

function call(name = "bash"): ToolExecution {
  return { token: "t", callId: `c-${name}`, rootCallId: "c", name, agentId: "a", workspace, actionClass: "WRITE_LOW", requestedMode: "EXECUTE",
    effectiveMode: "EXECUTE", arguments: { command: "ls" }, parentToken: null } as ToolExecution;
}
async function preToolUse(execution = call()): Promise<string | undefined> {
  const hooks = workspaceNativeHooks(workspace, () => "s1");
  expect(hooks).toBeDefined();
  await hooks!.prepare(execution);
  return hooks!.guard(execution);
}
const ORG = "managed-floor: required hook of the organisation floor acme-eng #7";

describe("required hooks deny", () => {
  it("a PreToolUse hook denies a matching tool call in an untrusted folder with no hooks file, naming the floor", async () => {
    const guard = program("org-guard", DENY);
    installLayer({ requiredHooks: { PreToolUse: [{ matcher: "bash", command: guard }] } });
    expect(await preToolUse()).toBe(`${ORG} PreToolUse #1: org guard says no`);
    // The matcher limits it: another tool is not sent to the hook.
    expect(await preToolUse(call("fs.read"))).toBeUndefined();
  });

  it("an abstaining hook lets the call through", async () => {
    const guard = program("org-ok", ABSTAIN);
    installLayer({ requiredHooks: { PreToolUse: [{ command: guard }] } });
    expect(await preToolUse()).toBeUndefined();
  });

  it("a UserPromptSubmit hook denies a prompt, and writes an evidence row that names the floor", async () => {
    const guard = program("org-prompt", DENY);
    installLayer({ requiredHooks: { UserPromptSubmit: [{ command: guard }] } });
    const rows: Record<string, unknown>[] = [];
    const denied = await denyPromptByCommandHooks({ workspace, prompt: "deploy it", sessionId: "s1", record: row => { rows.push(row as unknown as Record<string, unknown>); } });
    expect(denied).toBe(`${ORG} UserPromptSubmit #1: org guard says no`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ managedFloor: "acme-eng #7" });
  });

  it("a PermissionRequest hook denies before a person is asked", async () => {
    const guard = program("org-perm", DENY);
    installLayer({ requiredHooks: { PermissionRequest: [{ matcher: "bash", command: guard }] } });
    const hooks = workspaceNativeHooks(workspace, () => "s1");
    expect(await hooks!.permissionRequest!(call(), true)).toEqual({ deny: `${ORG} PermissionRequest #1: org guard says no` });
  });

  it("run with extensions.workspaceCommandHooks false, which stops only the folder's own hooks", async () => {
    const guard = program("org-guard", DENY);
    installLayer({ extensions: { workspaceCommandHooks: false }, requiredHooks: { PreToolUse: [{ command: guard }], UserPromptSubmit: [{ command: guard }] } });
    expect(await preToolUse()).toBe(`${ORG} PreToolUse #1: org guard says no`);
    expect(await denyPromptByCommandHooks({ workspace, prompt: "hello" })).toBe(`${ORG} UserPromptSubmit #1: org guard says no`);
  });

  it("with no floor, or a floor without requiredHooks, there are none", async () => {
    expect(organisationHookSetup()).toBeNull();
    expect(workspaceNativeHooks(workspace, () => "s1")).toBeUndefined();
    installLayer({ signing: { required: true } });
    expect(organisationHookSetup()).toBeNull();
    expect(await denyPromptByCommandHooks({ workspace, prompt: "hello" })).toBeUndefined();
  });

  it("a refused floor denies every deny-capable event without running anything", async () => {
    const marker = join(workspace, "ran.txt");
    const guard = program("org-mark", `touch ${marker}; exit 0`);
    installLayer({ requiredHooks: { PreToolUse: [{ command: guard }] } });
    rmSync(join(layer.dir!, "managed-roots.json"));
    expect(await preToolUse()).toMatch(/^managed-floor: required hook of the organisation floor refused: managed-floor: the organisation floor installed on this machine cannot be used/);
    expect(await denyPromptByCommandHooks({ workspace, prompt: "hello" })).toMatch(/managed-floor: the organisation floor installed on this machine cannot be used/);
    const hooks = workspaceNativeHooks(workspace, () => "s1");
    expect(await hooks!.permissionRequest!(call(), false)).toEqual({ deny: expect.stringMatching(/cannot be used/) });
    expect(() => realpathSync(marker)).toThrow();
  });
});

describe("the program check before every run", () => {
  it("a program that stops being root's after the session composed its hooks denies at the next call", async () => {
    // MUTATION: drop `?? rootOwnedProgramRefusal(...)` from the recheck in managedRequiredHooks.ts and the hook runs.
    const guard = program("org-ok", ABSTAIN);
    installLayer({ requiredHooks: { PreToolUse: [{ command: guard }] } });
    const hooks = workspaceNativeHooks(workspace, () => "s1")!;
    layer.foreignUid = true;
    const execution = call();
    await hooks.prepare(execution);
    expect(hooks.guard(execution)).toBe(`${ORG}: requiredHooks PreToolUse #1 cannot run: ${guard} must be a plain program file owned by root, `
      + "reached through real folders (no symbolic links) only root can change, and not writable by group, others or this user");
  });

  it("a program writable by group or others, or by this user, denies", async () => {
    const guard = program("org-ok", ABSTAIN, 0o775);
    installLayer({ requiredHooks: { PreToolUse: [{ command: guard }] } });
    expect(await preToolUse()).toMatch(/^managed-floor: required hook of the organisation floor acme-eng #7: requiredHooks PreToolUse #1 cannot run: .* must be a plain program file owned by root/);
    chmodSync(guard, 0o755);
    expect(await preToolUse()).toBeUndefined();
    layer.writable.add(guard);
    expect(await preToolUse()).toMatch(/acme-eng #7: requiredHooks PreToolUse #1 cannot run: /);
  });

  it("a symbolic link anywhere on the path refuses: the program itself, or a folder above it", () => {
    const real = program("org-ok", ABSTAIN);
    const base = dirname(layer.dir!);
    symlinkSync(real, join(base, "org-link"));
    expect(rootOwnedProgramRefusal(real)).toBeUndefined();
    expect(rootOwnedProgramRefusal(join(base, "org-link"))).toMatch(/no symbolic links/);
    mkdirSync(join(base, "bin"), { mode: 0o755 });
    writeFileSync(join(base, "bin", "guard"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    symlinkSync(join(base, "bin"), join(base, "bin-link"));
    expect(rootOwnedProgramRefusal(join(base, "bin", "guard"))).toBeUndefined();
    expect(rootOwnedProgramRefusal(join(base, "bin-link", "guard"))).toMatch(/no symbolic links/);
    // A folder on the way that someone else could write.
    layer.writable.add(join(base, "bin"));
    expect(rootOwnedProgramRefusal(join(base, "bin", "guard"))).toMatch(/only root can change/);
  });

  it("a relative, un-normalised, missing or folder path refuses", () => {
    const real = program("org-ok", ABSTAIN);
    expect(rootOwnedProgramRefusal("org-ok")).toBe("org-ok must be an absolute path with no . or .. parts");
    expect(rootOwnedProgramRefusal(`${dirname(real)}/./org-ok`)).toMatch(/must be an absolute path with no \. or \.\. parts/);
    expect(rootOwnedProgramRefusal(`${real}-missing`)).toBe(`${real}-missing cannot be checked (ENOENT)`);
    expect(rootOwnedProgramRefusal(dirname(real))).toMatch(/must be a plain program file/);
  });

  it("a hook through a linked folder denies at run time, naming the floor", async () => {
    // MUTATION: use statSync instead of lstatSync in rootOwnedDirectories and the linked folder passes.
    newLayerDir();
    const base = dirname(layer.dir!);
    mkdirSync(join(base, "bin"), { mode: 0o755 });
    writeFileSync(join(base, "bin", "guard"), `#!/bin/sh\n${ABSTAIN}\n`, { mode: 0o755 });
    symlinkSync(join(base, "bin"), join(base, "bin-link"));
    installLayer({ requiredHooks: { PreToolUse: [{ command: join(base, "bin-link", "guard") }] } });
    expect(await preToolUse()).toMatch(/^managed-floor: required hook of the organisation floor acme-eng #7: requiredHooks PreToolUse #1 cannot run: .*no symbolic links/);
    installLayer({ requiredHooks: { PreToolUse: [{ command: join(base, "bin", "guard") }] } });
    expect(await preToolUse()).toBeUndefined();
  });
});

it("asks the organisation, then the person, then the folder before a tool runs", async () => {
  const log = join(workspace, "order");
  const mark = (name: string) => {
    const body = `cat >/dev/null; echo ${name} >> "${log}"`;
    if (name === "organisation") return program(name, body);
    const path = join(process.env.AMC_HOME!, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
    return path;
  };
  installLayer({ requiredHooks: { PreToolUse: [{ command: mark("organisation") }] } });
  mkdirSync(join(workspace, ".amc"), { recursive: true });
  trustFolderForTest(workspace);
  for (const [root, label] of [[openPersonHooks(), "person"], [workspace, "folder"]] as const) {
    mkdirSync(join(root, ".amc"), { recursive: true });
    const command = [mark(label)];
    writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command }] }] } }));
    const review = loadNativeCommandHooks(root);
    if (review.status !== "untrusted") throw new Error(review.status);
    trustNativeCommandHooks(root, review.mark);
  }
  const runtime = workspaceNativeHooks(workspace, () => "ordered")!;
  expect(runtime.active).toBe(true);
  const execution = call();
  await runtime.prepare(execution);
  expect(runtime.guard(execution)).toBeUndefined();
  expect(await runtime.observe({ kind: "turn-end", turn: 1 })).toEqual([]);
  expect(runtime.reports()).toEqual([]);
  expect(readFileSync(log, "utf8")).toBe("organisation\nperson\nfolder\n");
});
