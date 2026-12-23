import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { addUserAsync, authenticateUser, initUsersConfig, revokeUserAsync, setUserPasswordAsync, usersConfigPath, usersConfigSigPath, verifyUsersConfigSignature } from "../src/auth/authApi.js";
import { replaceSignedList } from "../src/auth/signedListFiles.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const roots: string[] = [];
const folder = (): string => { const root = mkdtempSync(join(tmpdir(), "amc-signed-list-")); roots.push(root); return root; };
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
});
const next = { list: Buffer.from("new list"), signature: Buffer.from("new signature") };

describe("the list of accounts and its signature are saved as one step", () => {
  test("both files are replaced, and nothing else stays in the folder", () => {
    const root = folder(), list = join(root, "users.yaml"), signature = `${list}.sig`;
    writeFileSync(list, "old list"); writeFileSync(signature, "old signature");
    const lastStep = vi.fn(() => { expect(readFileSync(list, "utf8")).toBe("old list"); });
    replaceSignedList({ list, signature }, { ...next, previousList: Buffer.from("old list") }, lastStep);
    expect(lastStep).toHaveBeenCalledOnce();
    expect([readFileSync(list, "utf8"), readFileSync(signature, "utf8")]).toEqual(["new list", "new signature"]);
    expect(readdirSync(root).sort()).toEqual(["users.yaml", "users.yaml.sig"]);
  });

  test("the old list goes back when the signature cannot take its place", () => {
    const root = folder(), list = join(root, "users.yaml"), signature = `${list}.sig`;
    writeFileSync(list, "old list"); mkdirSync(signature);
    expect(() => replaceSignedList({ list, signature }, { ...next, previousList: Buffer.from("old list") })).toThrow();
    expect(readFileSync(list, "utf8")).toBe("old list");
    expect(readdirSync(root).sort()).toEqual(["users.yaml", "users.yaml.sig"]);
    rmSync(list);
    expect(() => replaceSignedList({ list, signature }, { ...next, previousList: null })).toThrow();
    expect(existsSync(list), "a first list without a signature would block a second try").toBe(false);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a folder that takes no new file stops it before the last step", () => {
    const root = folder(), list = join(root, "users.yaml"), lastStep = vi.fn();
    writeFileSync(list, "old list");
    chmodSync(root, 0o500);
    try { expect(() => replaceSignedList({ list, signature: `${list}.sig` }, { ...next, previousList: Buffer.from("old list") }, lastStep)).toThrow(); }
    finally { chmodSync(root, 0o700); }
    expect(lastStep).not.toHaveBeenCalled();
    expect(readFileSync(list, "utf8")).toBe("old list");
  });
});

describe("a new password", () => {
  const OLD = "owner-old-pass-123", NEW = "owner-new-pass-456";
  function workspace(): string {
    const root = folder();
    initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
    initUsersConfig({ workspace: root, username: "ada", password: OLD });
    return root;
  }
  const signsIn = (root: string, password: string): boolean => authenticateUser({ workspace: root, username: "ada", password }).ok;

  test("a step before the write that refuses changes nothing", async () => {
    const root = workspace(), before = readFileSync(usersConfigPath(root), "utf8");
    await expect(setUserPasswordAsync({ workspace: root, username: "ada", password: NEW }, { beforeWrite: () => { throw new Error("not now"); } })).rejects.toThrow("not now");
    expect(readFileSync(usersConfigPath(root), "utf8")).toBe(before);
    expect([signsIn(root, OLD), signsIn(root, NEW)]).toEqual([true, false]);
  });

  test("the old one still works when the signature could not be written", async () => {
    const root = workspace(), signature = readFileSync(usersConfigSigPath(root));
    const inTheWay = (): void => { rmSync(usersConfigSigPath(root)); mkdirSync(usersConfigSigPath(root)); };
    await expect(setUserPasswordAsync({ workspace: root, username: "ada", password: NEW }, { beforeWrite: inTheWay })).rejects.toThrow();
    rmSync(usersConfigSigPath(root), { recursive: true }); writeFileSync(usersConfigSigPath(root), signature);
    expect(verifyUsersConfigSignature(root).valid).toBe(true);
    expect([signsIn(root, OLD), signsIn(root, NEW)]).toEqual([true, false]);
  });

  test("it is saved and recorded when the list of sessions cannot be opened", async () => {
    const root = workspace(), sessions = join(root, ".amc", "studio", "sessions");
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    rmSync(sessions, { recursive: true, force: true });
    mkdirSync(join(root, ".amc", "studio"), { recursive: true }); writeFileSync(sessions, "");
    await expect(setUserPasswordAsync({ workspace: root, username: "ada", password: NEW }, { actor: { kind: "cli", osUser: "maria" } })).resolves.toMatchObject({ username: "ada" });
    expect([signsIn(root, OLD), signsIn(root, NEW)]).toEqual([false, true]);
    expect(stderr.mock.calls.map((call) => String(call[0])).join("")).toContain("They no longer work, because the password is new.");
    expect(readFileSync(join(root, ".amc", "studio", "audit", "human.log"), "utf8")).toContain("HUMAN_USER_CHANGE");
  });

  test("an account that is switched off gets none", async () => {
    const root = workspace();
    await addUserAsync({ workspace: root, username: "bob", password: OLD, roles: ["VIEWER"] });
    await revokeUserAsync({ workspace: root, username: "bob" });
    const before = readFileSync(usersConfigPath(root), "utf8");
    await expect(setUserPasswordAsync({ workspace: root, username: "bob", password: NEW })).rejects.toThrow("The account bob is switched off. A new password does not switch it on again.");
    expect(readFileSync(usersConfigPath(root), "utf8")).toBe(before);
  });
});
