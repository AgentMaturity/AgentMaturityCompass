import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { activeUserRecord, listUsers, usersConfigPath } from "../../src/auth/authApi.js";
import { usersFileSchema } from "../../src/auth/userSchema.js";
import { registerUserCommands } from "../../src/cli-user-commands.js";
import { makeFixture, type EsignFixture } from "./esignHarness.js";

let fx: EsignFixture;
beforeEach(() => { fx = makeFixture(); });
afterEach(() => { fx.cleanup(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

test("a users file written before fullName existed still parses, and its users print their user name", () => {
  const file = usersFileSchema.parse(YAML.parse(readFileSync(usersConfigPath(fx.workspace), "utf8")));
  const owner = file.users.find(user => user.username === "owner")!;
  expect(owner).not.toHaveProperty("fullName");
  const legacy = { ...file, users: file.users.map(({ fullName: _dropped, ...user }) => user) };
  expect(usersFileSchema.parse(legacy).users.map(user => user.username).sort()).toEqual(["approver", "owner", "second"]);
  expect(activeUserRecord(fx.workspace, owner.userId)?.fullName).toBeUndefined();
});

test("amc user add --full-name stores the printed name; blank names are refused", async () => {
  const passwordFile = join(fx.root, "new-user.password");
  writeFileSync(passwordFile, "esign-new-user-password-0004\n", { mode: 0o600 });
  vi.spyOn(process, "cwd").mockReturnValue(fx.workspace);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  const run = async (...args: string[]) => {
    const program = new Command().exitOverride();
    registerUserCommands(program);
    await program.parseAsync(["node", "amc", "user", "add", ...args, "--role", "APPROVER", "--password-file", passwordFile]);
  };
  await run("--username", "grace", "--full-name", "  Grace Hopper  ");
  expect(listUsers(fx.workspace).find(user => user.username === "grace")?.fullName).toBe("Grace Hopper");
  await expect(run("--username", "blank", "--full-name", "   ")).rejects.toThrow();
  expect(listUsers(fx.workspace).map(user => user.username)).not.toContain("blank");
});
