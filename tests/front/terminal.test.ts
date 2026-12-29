import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { linkTerminal } from "../../src/cli-account-commands.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { verifiedStudio } from "../../src/setup/openPrivately.js";
import { studioStatus } from "../../src/studio/studioSupervisor.js";

test("private links require an operator with a terminal on both ends", () => {
  const dir = mkdtempSync(join(tmpdir(), "operator-")), tty = { isTTY: true };
  expect(linkTerminal(dir, {}, tty, tty)).toBe(true);
  expect(linkTerminal(dir, {}, {}, tty)).toBe(false);
  expect(linkTerminal(dir, {}, tty, {})).toBe(false);
  for (const marker of [...AGENT_ENV_MARKERS, "CI", "GITHUB_ACTIONS", "AMC_HOST_DIR", "AMC_NO_SIGN", "AMC_STUDIO_DESKTOP"])
    expect(linkTerminal(dir, { [marker]: "1" }, tty, tty), marker).toBe(false);
});

test.skipIf(process.platform === "win32").each(["open", "up"])("%s start, up, account and down use one home workspace over SSH", async first => {
  const home = mkdtempSync(join(tmpdir(), "terminal-"));
  const env = { PATH: process.env.PATH, HOME: home, AMC_HOME: join(home, ".amc"), TMPDIR: tmpdir(),
    AMC_CREDENTIALS_FILE: join(home, ".credentials.yaml"), FIRST_UP: first === "up" ? "1" : "", AMC_VAULT_REMEMBER_FILE: join(home, "remember.json"), AMC_NO_AUTO_REBUILD: "1",
    AMC_BIND: "127.0.0.1", SSH_TTY: "test", NO_COLOR: "1" };
  const result = spawnSync("python3", ["tests/front/terminal.py", process.execPath, resolve("dist/cli.js")], { env, encoding: "utf8" });
  const workspace = join(home,"AMC");
  const state = studioStatus(workspace).state;
  if (state && await verifiedStudio(workspace)) {
    // Some sandboxed Macs forbid ps, so down safely refuses the unconfirmed pid. Clean up only our authenticated fixture.
    process.kill(state.pid,"SIGTERM");
    expect(result.stdout.trim()).toBe("pid inspection refused");
    await expect.poll(() => studioStatus(workspace).running,{timeout:30000}).toBe(false);
  }
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
  expect(studioStatus(join(home, "AMC")).running).toBe(false);
}, 450000);

if (process.platform !== "win32") test("chat announces setup just once at a terminal", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "first-chat-")));
  const env = { PATH: process.env.PATH, HOME: home, AMC_HOME: join(home, ".amc"), TMPDIR: tmpdir(),
    CHECK_FIRST_CHAT: realpathSync(mkdtempSync(join(tmpdir(), "first-project-"))), AMC_NO_AUTO_REBUILD: "1",
    AMC_VAULT_PASSPHRASE: "first-chat-fixture", AMC_VAULT_REMEMBER: "0", NO_COLOR: "1" };
  const result = spawnSync("python3", ["tests/front/terminal.py", process.execPath, resolve("dist/cli.js")], { env, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
}, 210000);

test("chat keeps the folder announcement out of a pipe", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pipe-chat-")));
  const result = spawnSync(process.execPath, [resolve("dist/cli.js"), "chat", "--provider", "stub", "--tools", "none"], {
    cwd: realpathSync(mkdtempSync(join(tmpdir(), "pipe-project-"))), encoding: "utf8", input: "",
    env: { PATH: process.env.PATH, HOME: home, AMC_HOME: join(home, ".amc"), AMC_VAULT_PASSPHRASE: "pipe-chat-fixture", AMC_VAULT_REMEMBER: "0" }
  });
  expect(result.stderr + result.stdout).toContain("requires a terminal");
  expect(result.stderr + result.stdout).not.toContain("AMC makes this folder ready.");
});
