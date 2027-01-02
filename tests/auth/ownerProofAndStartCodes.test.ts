import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { addUser, initUsersConfig } from "../../src/auth/authApi.js";
import { ensureFirstPerson } from "../../src/auth/firstPerson.js";
import { acceptOwnerLink } from "../../src/auth/ownerLink.js";
import { ownerCodeReader, protectCommand } from "../../src/auth/ownerProofCli.js";
import { issueStartCode, takeStartCode } from "../../src/auth/startCodes.js";
import { lockHostVault } from "../../src/identity/hostVault.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { createHostUser } from "../../src/workspaces/hostDb.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { nextFixtureCode } from "../helpers/ownerFactor.js";

const LOADED_MS = 120_000;
const cwd = process.cwd();
let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "owner-proof-")));
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials.yaml"));
  process.chdir(root);
});
afterEach(() => {
  process.chdir(cwd);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  lockVault(root);
  lockHostVault(root);
  rmSync(root, { recursive: true, force: true });
});

test("protect names only a new private file in JSON and cannot replace a linked authenticator", async () => {
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  const { owner } = initUsersConfig({ workspace: root, username: "local-owner", password: randomUUID() });
  const account = { kind: "workspace" as const, root, userId: owner.userId, username: owner.username };
  const out = join(root, "setup");
  const run = (...args: string[]) => protectCommand().parseAsync(args, { from: "user" });
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  await expect(run("absent")).rejects.toThrow("Choose an active workspace owner.");
  await expect(run(owner.username, "--json")).rejects.toThrow("Use --out with --json");
  vi.stubEnv("AMC_STARTED_BY_AI", "1");
  await expect(run(owner.username, "--out", out)).rejects.toThrow("Use an operator terminal");
  vi.stubEnv("AMC_STARTED_BY_AI", "");
  expect(existsSync(out)).toBe(false);
  lockVault(root);
  await run(owner.username, "--json", "--out", out);
  expect(output.mock.calls).toEqual([[JSON.stringify({ ok: true, file: out, ttlSeconds: 600 })]]);
  expect(statSync(out).mode & 0o777).toBe(0o600);
  await expect(run(owner.username, "--out", out)).rejects.toMatchObject({ code: "EEXIST" });
  const read = ownerCodeReader(out)!;
  const code = await read();
  expect(acceptOwnerLink(account, code)).toBe(true);
  expect(acceptOwnerLink(account, code)).toBe(false);
  chmodSync(out, 0o644);
  await expect(read()).rejects.toThrow("private file");
  nextFixtureCode(account);
  await expect(run(owner.username, "--out", out + "-next")).rejects.toThrow("Already linked");
  expect(existsSync(out + "-next")).toBe(false);
}, LOADED_MS);

test("host enrollment distinguishes an administrator from a regular user", async () => {
  const admin = createHostUser({ hostDir: root, username: "host-admin", password: randomUUID(), isHostAdmin: true });
  createHostUser({ hostDir: root, username: "reader", password: randomUUID() });
  const file = join(root, "link");
  const run = (username: string) => protectCommand(true).parseAsync(["--dir", root, "--username", username, "--out", file], { from: "user" });
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  await expect(run("reader")).rejects.toThrow("Choose an active host administrator");
  await run(admin.username);
  expect(output).toHaveBeenCalledWith("Saved a private setup code. Use it in Studio within ten minutes.");
  expect(acceptOwnerLink({ kind: "host", root, username: admin.username, userId: admin.userId }, await ownerCodeReader(file)!())).toBe(true);
}, LOADED_MS);

test("start links respect purpose, signed identity, expiry, consumption and the single-user boundary", async () => {
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  await ensureFirstPerson(root);
  const take = (code: string) => takeStartCode(root, "owner", code);
  expect(take("absent")).toBeNull();
  const chat = await issueStartCode(root, "chat");
  const code = await issueStartCode(root, "owner");
  const file = join(root, ".amc/studio/start-codes/owner.json");
  const raw = readFileSync(file, "utf8");
  const row = JSON.parse(raw) as { signature?: string; issued: number };
  expect(take(chat)).toBeNull();
  for (const change of [{ signature: undefined }, { signature: "invalid" }, { purpose: "chat" }]) {
    writeFileSync(file, JSON.stringify({ ...row, ...change }));
    expect(take(code)).toBeNull();
  }
  writeFileSync(file, raw);
  const clock = vi.spyOn(Date, "now").mockReturnValue(row.issued - 1);
  expect(take(code)).toBeNull();
  clock.mockReturnValue(row.issued + 600_000);
  expect(take(code)).toBeNull();
  clock.mockRestore();
  const person = takeStartCode(root, "owner", code, false);
  expect(person?.roles).toEqual(["OPERATOR"]);
  expect(take(code)?.userId).toBe(person?.userId);
  expect(take(code)).toBeNull();
  const { owner } = initUsersConfig({ workspace: root, username: "named-owner", password: randomUUID() });
  expect(takeStartCode(root, "chat", chat)).toBeNull();
  await expect(issueStartCode(root, "owner")).rejects.toThrow("Sign in to this workspace");
  expect(takeStartCode(root, "chat", await issueStartCode(root, "chat"))?.userId).toBe(owner.userId);
  const outstanding = await issueStartCode(root, "chat");
  addUser({ workspace: root, username: "second", roles: ["OPERATOR"], password: randomUUID() });
  expect(takeStartCode(root, "chat", outstanding)).toBeNull();
  await expect(issueStartCode(root, "chat")).rejects.toThrow("Sign in to this workspace");
}, LOADED_MS);
