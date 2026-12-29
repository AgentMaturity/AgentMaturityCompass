import { fixtureLogin } from "./helpers/ownerFactor.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Command } from "commander";
import inquirer from "inquirer";
import { afterEach, describe, expect, test, vi } from "vitest";
import { addUser, authenticateUser, createSession, initUsersConfig, listUsers, usersConfigPath, verifyUsersConfigSignature } from "../src/auth/authApi.js";
import { registerUserCommands } from "../src/cli-user-commands.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

/**
 * LIVE-VAULT-06: `amc user init|add|password` without a terminal take `--password-file` (never an inline password),
 * `amc user init` never replaces an existing users.yaml without `--force`, and `amc user password` resets a password.
 * Spawns the built CLI (run `npm run build` first) with stdin from /dev/null, as a script or service would.
 */
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  while (roots.length > 0) {
    const root = roots.pop()!;
    lockVault(join(root, "ws"));
    rmSync(root, { recursive: true, force: true });
  }
});

function fixture(simulateDifferentOwner = false, pipe?: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-cli-users-")));
  roots.push(root);
  const workspace = join(root, "ws");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const secret = (name: string, value: string) => { const file = join(root, name); writeFileSync(file, `${value}\n`, { mode: 0o600 }); return file; };
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", AMC_VAULT_REMEMBER: "0" };
  for (const name of AGENT_ENV_MARKERS) delete env[name];
  // Model a file owned by a different uid without requiring root or changing ownership on the host.
  const argsBeforeCli = simulateDifferentOwner ? ["--import", "data:text/javascript," +
    encodeURIComponent("const uid = process.geteuid(); process.geteuid = () => uid + 1;")] : [];
  const amc = (...args: string[]) => {
    const result = spawnSync(process.execPath, [...argsBeforeCli, resolve(process.cwd(), "dist/cli.js"), ...args], { cwd: workspace, env, encoding: "utf8", input: pipe, stdio: [pipe ? "pipe" : "ignore", "pipe", "pipe"] });
    return { status: result.status, stdout: result.stdout, out: `${result.stdout}\n${result.stderr}` };
  };
  return { workspace, secret, amc };
}

describe("amc user without a terminal", () => {
  test.skipIf(process.platform === "win32")("init takes --password-file, refuses to replace users.yaml without --force, and password resets it", () => {
    const { workspace, secret, amc } = fixture();
    const first = secret("owner.pw", "owner-cli-pass-123");
    const init = amc("user", "init", "--username", "owner", "--password-file", first);
    expect(init.status, init.out).toBe(0);
    expect(existsSync(usersConfigPath(workspace))).toBe(true);
    const created = readFileSync(usersConfigPath(workspace));

    const again = amc("user", "init", "--username", "owner", "--password-file", first);
    expect(again.status).toBe(1);
    expect(again.out).toContain("users.yaml already exists; pass --force to replace every account, or use amc user add");
    expect(readFileSync(usersConfigPath(workspace))).toEqual(created);

    const denied = amc("user", "init", "--username", "owner", "--password-file", first, "--force");
    expect(denied.status).not.toBe(0);
    expect(denied.out).toContain("current session");
    expect(amc("user", "password", "owner", "--password-file", first).status).not.toBe(0);
    expect(readFileSync(usersConfigPath(workspace))).toEqual(created);
    const file = join(workspace, "pair.code");
    expect(amc("user", "protect", "owner").status).not.toBe(0);
    const link = amc("user", "protect", "owner", "--out", file, "--json");
    expect(link.status, link.out).toBe(0);
    expect(JSON.parse(link.stdout)).toMatchObject({ ok: true, ttlSeconds: 600 });
    const setup = readFileSync(file, "utf8").trim();
    expect(setup).toMatch(/^[a-f0-9]{40}$/);
    expect(link.out).not.toContain(setup);
    expect(amc("user", "protect", "owner", "--out", file).status).not.toBe(0);
    const proof = secret("otp1", fixtureLogin(workspace).oneTimeCode!);
    expect(amc("user", "protect", "owner", "--out", file + "2").status).not.toBe(0);
    expect(amc("user", "init", "--username", "owner", "--password-file", first, "--force", "--current-password-file", first).status).not.toBe(0);
    const forced = amc("user", "init", "--username", "owner", "--password-file", first, "--force", "--current-password-file", first, "--authenticator-file", proof);
    expect(forced.status, forced.out).toBe(0);

    const reset = amc("user", "password", "owner", "--password-file", secret("owner-new.pw", "owner-cli-pass-456"), "--current-password-file", first, "--authenticator-file", secret("otp2", fixtureLogin(workspace).oneTimeCode!));
    expect(reset.status, reset.out).toBe(0);
    expect(authenticateUser({ workspace, username: "owner", password: "owner-cli-pass-456" }).ok).toBe(true);
    expect(authenticateUser({ workspace, username: "owner", password: "owner-cli-pass-123" }).ok).toBe(false);
    expect(`${init.out}${reset.out}`).not.toContain("owner-cli-pass-");
  }, 120_000);

  test.skipIf(process.platform === "win32").each(["public", "foreign"])("all account commands refuse a %s file before changing state", kind => {
    const { workspace, secret, amc } = fixture(kind === "foreign");
    const file = secret("public.pw", "must-never-be-printed");
    if (kind === "public") chmodSync(file, 0o644);
    for (const argv of [
      ["user", "init", "--username", "owner"],
      ["user", "add", "--username", "another", "--role", "VIEWER"],
      ["user", "password", "owner"],
      ["host", "user", "add", "--dir", workspace, "--username", "host-owner"]
    ]) {
      const result = amc(...argv, "--password-file", file);
      expect(result.status, argv.join(" ")).not.toBe(0);
      expect(result.out).toMatch(/0600|mode 600/);
      expect(result.out).not.toContain("must-never-be-printed");
    }
    expect(existsSync(usersConfigPath(workspace))).toBe(false);
  });

  test.skipIf(process.platform === "win32")("the desktop pipe is restricted to first setup", () => {
    const { workspace, secret, amc } = fixture(false, "desktop-owner-password");
    const good = secret("next.pw", "new-password-123");
    expect(amc("user", "init", "--username", "owner", "--password-file", "/dev/stdin").status).toBe(0);
    for (const argv of [
      ["user", "add", "--username", "other", "--role", "VIEWER", "--password-file"],
      ["user", "password", "owner", "--password-file"],
      ["host", "user", "add", "--dir", workspace, "--username", "owner", "--password-file"],
      ["user", "init", "--username", "owner", "--force", "--password-file"],
      ["user", "password", "owner", "--password-file", good, "--current-password-file"],
      ["user", "password", "owner", "--password-file", good, "--session-file"]
    ]) {
      const result = amc(...argv, "/dev/stdin");
      expect(result.status).not.toBe(0);
      expect(result.out).toContain("0600");
    }
  }, 60_000);

  test.skipIf(process.platform === "win32")("owners can reset another account with one current proof", () => {
    const { workspace, secret, amc } = fixture();
    const password = "current-owner-pass-317";
    const { owner } = initUsersConfig({ workspace, username: "owner", password });
    addUser({ workspace, username: "member", password: "existing-member-pass-12", roles: ["VIEWER"] });
    const session = createSession({ workspace, user: owner });
    const args = ["user", "password", "member", "--password-file", secret("member.pw", "new-member-pass-314")];
    const token = secret("owner.session", session.token);
    const current = secret("current.pw", password);
    const original = readFileSync(usersConfigPath(workspace));
    const conflict = amc(...args, "--session-file", token, "--current-password-file", current);
    expect(conflict.status).not.toBe(0);
    expect(conflict.out).toContain("one method");
    expect(readFileSync(usersConfigPath(workspace))).toEqual(original);
    const signed = amc(...args, "--session-file", token);
    expect(signed.status, signed.out).toBe(0);
    expect(signed.out).not.toContain(session.token);
    const other = amc(...args.slice(0, -1), secret("again.pw", "later-member-pass-159"), "--as-user", "owner", "--current-password-file", current, "--authenticator-file", secret("owner.otp", fixtureLogin(workspace).oneTimeCode!));
    expect(other.status, other.out).toBe(0);
    expect(authenticateUser({ workspace, username: "member", password: "later-member-pass-159" }).ok).toBe(true);
  });

  test("host user creation offers the terminal option", () => {
    const { workspace, amc, secret } = fixture();
    const argv = ["host", "user", "add", "--dir", workspace, "--username", "first"];
    expect(amc(...argv).out).toContain("No terminal for the password prompt");
    if (process.platform === "win32")
      expect(amc(...argv, "--password-file", secret("owner.pw", "private-password")).out).toContain("terminal prompt");
  });

  test.skipIf(process.platform === "win32")("without --password-file it names the option instead of failing in the prompt; an empty or short file is refused (LIVE-VAULT-13)", () => {
    const { secret, amc } = fixture();
    const bare = amc("user", "init");
    expect(bare.status).toBe(1);
    expect(bare.out).toContain("amc user init --username <name> --password-file <path>");
    const missing = amc("user", "init", "--username", "owner");
    expect(missing.status).toBe(1);
    expect(missing.out).toContain("No terminal for the password prompt: pass --password-file <path> (a private file holding the password).");
    const empty = amc("user", "init", "--username", "owner", "--password-file", secret("empty.pw", ""));
    expect(empty.status).toBe(1);
    expect(empty.out).toContain("password file is empty");
    const eleven = amc("user", "init", "--username", "owner", "--password-file", secret("eleven.pw", "eleven-char"));
    expect(eleven.status).toBe(1);
    expect(eleven.out).toContain("password must be at least 12 characters");
    expect(amc("user", "init", "--username", "owner", "--password-file", secret("twelve.pw", "twelve-chars")).status).toBe(0);
    const add = amc("user", "add", "--username", "viewer", "--role", "VIEWER");
    expect(add.status).toBe(1);
    expect(add.out).toContain("--password-file");
  });
});

function accounts(terminal: boolean) {
  const { workspace, secret } = fixture();
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_REMEMBER", "0");
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  vi.spyOn(process, "stdin", "get").mockReturnValue({ isTTY: terminal } as typeof process.stdin);
  const printed = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const errors = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const run = async (...args: string[]) => {
    const program = new Command().exitOverride().option("--yes");
    registerUserCommands(program);
    await program.parseAsync(["user", ...args], { from: "user" });
  };
  const active = () => listUsers(workspace).filter(row => row.status === "ACTIVE").map(row => row.username);
  return { workspace, secret, run, active, printed, errors };
}

const agents = "The agents you have now go on as they are. The next change of a plan still needs a yes from somebody else.";

test("the owner confirms once before taking the last other person out", async () => {
  const { workspace, run, active, errors } = accounts(true);
  initUsersConfig({ workspace, username: "owner", password: "test-owner-12345" });
  addUser({ workspace, username: "Ari", password: "test-other-12345", roles: ["VIEWER"] });
  const before = readFileSync(usersConfigPath(workspace));
  const ask = vi.fn().mockResolvedValueOnce({ remove: false }).mockResolvedValueOnce({ remove: true });
  vi.spyOn(inquirer, "createPromptModule").mockReturnValue(ask as unknown as ReturnType<typeof inquirer.createPromptModule>);
  await run("revoke", "ari");
  expect(errors).toHaveBeenCalledWith(expect.stringContaining(agents));
  expect(ask).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ type: "confirm", default: false, message: expect.stringContaining("Take Ari out?") })]);
  expect(errors).toHaveBeenCalledWith("Nothing changed.\n");
  expect(readFileSync(usersConfigPath(workspace))).toEqual(before);
  await run("revoke", "ARI");
  expect(ask).toHaveBeenCalledTimes(2);
  expect(active()).toEqual(["owner"]);
  expect(verifyUsersConfigSignature(workspace).valid).toBe(true);
  await expect(run("revoke", "owner", "--yes")).rejects.toThrow("no active OWNER");
});

test("a script needs --yes to leave one active person and no prompt when two remain", async () => {
  const { workspace, run, active, errors } = accounts(false);
  initUsersConfig({ workspace, username: "owner", password: "test-owner-12345" });
  for (const username of ["ana", "ben"]) addUser({ workspace, username, password: "test-other-12345", roles: ["VIEWER"] });
  await run("revoke", "ana");
  expect(active()).toEqual(["ben", "owner"]);
  await expect(run("revoke", "ben")).rejects.toThrow("--yes");
  expect(active()).toEqual(["ben", "owner"]);
  await run("revoke", "ben", "--yes");
  expect(errors).toHaveBeenCalledWith(expect.stringContaining(agents));
  expect(active()).toEqual(["owner"]);
  expect(verifyUsersConfigSignature(workspace).valid).toBe(true);
});

test("an owner can check who will stay, including lent rights and an end date", async () => {
  const { run, printed, workspace } = accounts(true);
  const ask = vi.spyOn(inquirer, "prompt").mockResolvedValue({ value: "test-new-person-12345" });
  await run("init", "--username", "owner");
  await expect(run("init", "--username", "again")).rejects.toThrow("already exists");
  const until = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  await run("add", "--username", "member", "--role", "VIEWER", "--until", until, "--full-name", "Test Member");
  await run("lend", "member", "--role", "APPROVER", "--until", until, "--for", "owner");
  await run("list");
  expect(printed).toHaveBeenCalledWith(expect.stringMatching(/member .*status=ACTIVE.*last day=.*lent=APPROVER for owner/));
  await run("lend", "member", "--end");
  await run("role", "set", "member", "--roles", "AUDITOR");
  expect(listUsers(workspace).find(user => user.username === "member")).toMatchObject({ roles: ["AUDITOR"], fullName: "Test Member" });
  await expect(run("revoke", "owner")).rejects.toThrow("no active OWNER");
  expect(ask).toHaveBeenCalledTimes(4);
  await run("verify");
  expect(printed).toHaveBeenCalledWith(expect.stringContaining("Users signature valid"));
});

test("a script manages accounts with private files and a current owner session", async () => {
  const { workspace, run, secret } = accounts(false);
  await expect(run("init")).rejects.toThrow("without a terminal");
  await expect(run("init", "--username", "owner")).rejects.toThrow("No terminal");
  const passwordFile = secret("test.pw", "test-init-user-1234");
  if (process.platform === "win32") {
    await expect(run("init", "--username", "owner", "--password-file", passwordFile)).rejects.toThrow("private file");
    return;
  }
  await expect(run("init", "--username", "owner", "--password-file", secret("short", "short"))).rejects.toThrow("at least");
  await run("init", "--username", "owner", "--password-file", passwordFile);
  await run("add", "--username", "member", "--role", "VIEWER", "--password-file", passwordFile);
  const owner = listUsers(workspace).find(person => person.username === "owner")!;
  const token = secret("proof", createSession({ workspace, user: owner }).token);
  const args = ["password", "member", "--password-file", secret("next.pw", "test-new-member-1234")];
  await expect(run(...args)).rejects.toThrow("current session");
  await expect(run(...args, "--session-file", token, "--as-user", "owner")).rejects.toThrow("one method");
  await expect(run(...args, "--spare-code", "--session-file", token)).rejects.toThrow("one method");
  await run(...args, "--session-file", token);
  expect(authenticateUser({ workspace, username: "member", password: "test-new-member-1234" }).ok).toBe(true);
});

test("only active accounts count when the owner takes somebody out", async () => {
  const { workspace, run, active } = accounts(false);
  const endsTs = Date.now() + 86_400_000;
  initUsersConfig({ workspace, username: "owner", password: "test-owner-12345" });
  addUser({ workspace, username: "temporary", password: "test-other-12345", roles: ["VIEWER"], endsTs });
  addUser({ workspace, username: "Jos\u00e9", password: "test-other-12345", roles: ["VIEWER"] });
  vi.spyOn(Date, "now").mockReturnValue(endsTs);
  await expect(run("revoke", " JOSE\u0301 ")).rejects.toThrow("--yes");
  expect(active()).toContain("Jos\u00e9");
});

test("an account command explains where to type a spare code without echoing it", async () => {
  const { run, errors } = accounts(false), before = process.argv, value = "a".repeat(32);
  const args = ["password", "owner", "--code=" + value];
  process.argv = ["node", "amc", "user", ...args];
  try {
    await expect(run(...args)).rejects.toMatchObject({ code: "commander.unknownOption" });
    const said = errors.mock.calls.map(([line]) => String(line)).join("");
    expect(said).toContain("type another code when AMC asks");
    expect(said).not.toContain(value);
  } finally { process.argv = before; }
});
