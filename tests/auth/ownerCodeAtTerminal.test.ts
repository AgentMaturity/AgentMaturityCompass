import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initUsersConfig } from "../../src/auth/authApi.js";
import { acceptOwnerLink } from "../../src/auth/ownerLink.js";
import { ownerCodeReader, protectCommand } from "../../src/auth/ownerProofCli.js";
import { hostVaultExists, lockHostVault } from "../../src/identity/hostVault.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { createHostUser } from "../../src/workspaces/hostDb.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { setStdinTTY } from "../helpers/reasoningMemoryFixture.js";

/** The parts of the owner's first authenticator that need a person at a terminal. */
const LOADED_MS = 120_000;
interface Question { type: string; mask: string; message: string; validate: (value: string) => true | string }
const terminal = vi.hoisted(() => ({ asked: [] as Question[], typed: "" }));
vi.mock("inquirer", () => ({ default: { prompt: async (questions: Question[]) => {
  terminal.asked.push(...questions);
  return { value: terminal.typed };
} } }));

const cwd = process.cwd();
const stdin = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const stdout = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
const setStdoutTTY = (value: boolean) => { Object.defineProperty(process.stdout, "isTTY", { value, configurable: true }); };
let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "owner-terminal-")));
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials.yaml"));
  process.chdir(root);
});
afterEach(() => {
  process.chdir(cwd);
  for (const [stream, was] of [[process.stdin, stdin], [process.stdout, stdout]] as const) {
    if (was) Object.defineProperty(stream, "isTTY", was);
    else delete (stream as { isTTY?: boolean }).isTTY;
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  lockVault(root);
  lockHostVault(root);
  rmSync(root, { recursive: true, force: true });
});

test("the owner's six digits are asked for behind a mask, and a pipe is never asked", async () => {
  setStdinTTY(false);
  expect(ownerCodeReader()).toBeUndefined();
  setStdinTTY(true);
  terminal.typed = "123456";
  expect(await ownerCodeReader()!()).toBe("123456");
  expect(terminal.asked).toMatchObject([{ type: "password", mask: "*", message: "Current authenticator code" }]);
  const { validate } = terminal.asked[0]!;
  expect(validate(" 123456 ")).toBe(true);
  for (const wrong of ["", "12345", "1234567", "12345a"]) expect(validate(wrong)).toBe("Enter six digits");
});

test("a setup code without a file is shown at a terminal only, and it is the code that pairs this owner", async () => {
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  const { owner } = initUsersConfig({ workspace: root, username: "local-owner", password: randomUUID() });
  const account = { kind: "workspace" as const, root, userId: owner.userId, username: owner.username };
  const written = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const run = () => protectCommand().parseAsync([owner.username], { from: "user" });
  setStdoutTTY(false);
  await expect(run()).rejects.toThrow("Use a terminal or choose a new private file with --out.");
  expect(written).not.toHaveBeenCalled();
  setStdoutTTY(true);
  await run();
  const lines = written.mock.calls.map(([text]) => String(text)).join("").split("\n");
  expect(lines).toEqual(["Private setup code for the next ten minutes", expect.stringMatching(/^[0-9a-f]{40}$/), ""]);
  expect(acceptOwnerLink(account, "0".repeat(40))).toBe(false);
  expect(acceptOwnerLink(account, lines[1]!)).toBe(true);
}, LOADED_MS);

test("an agent session gets no host setup code, and no host vault is made for it", async () => {
  const admin = createHostUser({ hostDir: root, username: "host-admin", password: randomUUID(), isHostAdmin: true });
  const written = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  setStdoutTTY(true);
  vi.stubEnv("AMC_STARTED_BY_AI", "1");
  await expect(protectCommand(true).parseAsync(["--dir", root, "--username", admin.username], { from: "user" }))
    .rejects.toThrow("Use an operator terminal outside an agent session.");
  expect(hostVaultExists(root)).toBe(false);
  expect(written).not.toHaveBeenCalled();
}, LOADED_MS);
