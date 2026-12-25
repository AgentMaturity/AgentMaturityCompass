import { fixtureLogin } from "./helpers/ownerFactor.js";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { addUser, authenticateUser, createSession, initUsersConfig, usersConfigPath } from "../src/auth/authApi.js";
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
  while (roots.length > 0) {
    const root = roots.pop()!;
    lockVault(join(root, "ws"));
    rmSync(root, { recursive: true, force: true });
  }
});

function fixture(simulateDifferentOwner = false, pipe?: string) {
  const root = mkdtempSync(join(tmpdir(), "amc-cli-users-"));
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
    return { status: result.status, out: `${result.stdout}\n${result.stderr}` };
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
    expect(JSON.parse(link.out)).toMatchObject({ ok: true, ttlSeconds: 600 });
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
