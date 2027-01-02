import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { test, expect } from "vitest";
import { addUser, listVerifiedUsers, revokeUser } from "../src/auth/authApi.js";
import { withProbeOperator } from "../scripts/deploy/rollback-drill.mjs";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";
import { governedTurnProbe } from "../scripts/deploy/governed-turn-probe.mjs";

test("an interrupted create still revokes the predetermined operator", async () => {
  const commands: string[][] = [];
  await expect(withProbeOperator((args: string[]) => {
    commands.push(args.slice(7));
    return { status: commands.length === 1 ? 1 : 0, stdout: "" };
  }, "rehearsal", () => { throw new Error("must not run"); })).rejects.toThrow("could not create");
  expect(commands).toEqual([["create", expect.stringMatching(/^amc-probe-[a-f0-9]{24}$/)], ["revoke", commands[0]![1]]]);
});

test("a deployment check signs in as an operator and verifies an anchored no-tool run", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  const username = "check", password = randomBytes(24).toString("hex");
  try {
    addUser({ workspace: f.workspace, username, password, roles: ["OPERATOR"] });
    const options = { baseUrl: f.base, username, password, timeoutMs: 30000, pollMs: 100 };
    const result = await governedTurnProbe(options);
    expect(result.status, JSON.stringify(result.steps)).toBe("verified");
    expect(result.verification).toBe("externally-anchored");
    expect(JSON.stringify(result).includes(password)).toBe(false);
    revokeUser({ workspace: f.workspace, username });
    expect((await governedTurnProbe(options)).status).toBe("failed");
  } finally { await f.close(); }
}, 90000);

test("the rehearsal CLI uses the mounted passphrase and revokes its operator even after an interruption", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const dir = join(f.root, "bin");
    mkdirSync(dir);
    writeFileSync(join(dir, "amc"), `#!/bin/sh\nexec node "${resolve("dist/cli.js")}" "$@"\n`, { mode: 0o700 });
    const file = join(f.root, "passphrase");
    writeFileSync(file, process.env.AMC_VAULT_PASSPHRASE! + "\n", { mode: 0o600 });
    const commands: string[][] = [];
    const docker = (args: string[]) => {
      expect(args.slice(0, 3)).toEqual(["exec", "rehearsal", "node"]);
      commands.push(args);
      return spawnSync(process.execPath, args.slice(3), { cwd: f.workspace, encoding: "utf8", env: {
        ...process.env, PATH: dir + ":" + process.env.PATH, AMC_WORKSPACE_DIR: f.workspace,
        AMC_VAULT_PASSPHRASE: undefined, AMC_VAULT_PASSPHRASE_FILE: file
      } });
    };
    let name = "", secret = "";
    await expect(withProbeOperator(docker, "rehearsal", async ({ username, password }: {username: string; password: string}) => {
      name = username;
      secret = password;
      const result = await governedTurnProbe({ baseUrl: f.base, username, password, timeoutMs: 30000, pollMs: 100 });
      expect(result.status, JSON.stringify(result.steps)).toBe("verified");
      throw new Error("test interruption");
    })).rejects.toThrow("test interruption");
    expect(listVerifiedUsers(f.workspace).users.find(u => u.username === name)).toMatchObject({ status: "REVOKED", roles: ["OPERATOR"] });
    expect(commands).toHaveLength(2);
    expect(JSON.stringify(commands).includes(secret)).toBe(false);
  } finally { await f.close(); }
}, 120000);

test("the deployment rehearsal removes its operator when only the owner will stay", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { alone: true });
  try {
    const dir = join(f.root, "bin"), username = "amc-probe-" + randomBytes(12).toString("hex");
    mkdirSync(dir);
    writeFileSync(join(dir, "amc"), `#!/bin/sh\nexec node "${resolve("dist/cli.js")}" "$@"\n`, { mode: 0o700 });
    addUser({ workspace: f.workspace, username, password: randomBytes(24).toString("hex"), roles: ["OPERATOR"] });
    const revoke = spawnSync(process.execPath, [resolve("scripts/deploy/probe-operator.mjs"), "revoke", username], {
      cwd: f.workspace, env: { ...process.env, PATH: dir + ":" + process.env.PATH, AMC_WORKSPACE_DIR: f.workspace }
    });
    expect(revoke.status).toBe(0);
    const users = listVerifiedUsers(f.workspace).users;
    expect(users.find(user => user.username === username)?.status).toBe("REVOKED");
    expect(users.filter(user => user.status === "ACTIVE").map(user => user.roles)).toEqual([["OWNER"]]);
  } finally { await f.close(); }
}, 90000);

test("the rollback check removes its operator in an image with an earlier AMC too", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-earlier-"))), username = "amc-probe-" + randomBytes(12).toString("hex"), done = join(dir, "done");
  try {
    // The earlier command has no question, and it refuses an option that it does not know.
    writeFileSync(join(dir, "amc"), `#!/bin/sh\nfor word; do [ "$word" = --yes ] && exit 1; done\necho "$*" >> "${done}"\n`, { mode: 0o700 });
    const revoke = spawnSync(process.execPath, [resolve("scripts/deploy/probe-operator.mjs"), "revoke", username], {
      cwd: dir, env: { ...process.env, PATH: dir + ":" + process.env.PATH, AMC_WORKSPACE_DIR: dir }
    });
    expect(revoke.status).toBe(0);
    expect(readFileSync(done, "utf8")).toBe(`user revoke ${username}\n`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
