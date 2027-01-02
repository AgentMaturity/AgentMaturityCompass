/**
 * P1-02 follow-up: on a filesystem without hard links (linkSync fails EPERM, ENOTSUP...), the control-file lock the lease
 * revocation store and other signed stores take falls back to an exclusive `wx` create: still one holder at a time,
 * released by its owner. Any other linkSync failure still throws.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test, vi } from "vitest";

const link = vi.hoisted(() => ({ code: "EPERM" as string | null, readOnly: "" }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, unlinkSync: (path: Parameters<typeof actual.unlinkSync>[0]) => {
    if (path === link.readOnly) throw Object.assign(new Error("Read-only folder"), { code: "EROFS" });
    actual.unlinkSync(path);
  }, linkSync: (...args: Parameters<typeof actual.linkSync>) => {
    if (link.code === null) return actual.linkSync(...args);
    throw Object.assign(new Error(`${link.code}: operation not permitted, link`), { code: link.code });
  } };
});
const { acquireControlFileLock, ControlFileLockError, withControlFileLock } = await import("../../src/lifecycle/controlFileLock.js");

const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-lock-nolinks-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const lockPath = join(root, ".revocations.lock");

test("the writer can save again when its folder becomes writable", () => {
  link.code = null;
  const input = { root, name: "copy", timeoutMs: 0 };
  const lock = join(root, ".copy.lock"), queue = join(root, ".copy-locks");
  link.readOnly = lock;
  try {
    withControlFileLock({ ...input, operation: () => undefined });
    const { token } = JSON.parse(readFileSync(lock, "utf8")) as { token: string };
    expect(readdirSync(queue)).toEqual([`${token}.json`]);
    expect(() => withControlFileLock({ ...input, operation: () => "second" })).toThrow(ControlFileLockError);
  } finally { link.readOnly = ""; }
  withControlFileLock({ ...input, operation: () => {
    expect(() => withControlFileLock({ ...input, operation: () => "second" })).toThrow(ControlFileLockError);
  } });
  expect(existsSync(lock)).toBe(false);
  expect(readdirSync(queue)).toEqual([]);
});

test("a delayed release checks its owner again and leaves the next writer in place", () => {
  link.code = null;
  const input = { root, name: "replace", timeoutMs: 0 };
  const lock = join(root, ".replace.lock"), queue = join(root, ".replace-locks");
  const first = acquireControlFileLock(input);
  const owner = readFileSync(lock);
  writeFileSync(lock, "");
  first();
  expect(readdirSync(queue)).toHaveLength(1);
  writeFileSync(lock, owner);
  const second = acquireControlFileLock(input);
  unlinkSync(lock);
  const third = acquireControlFileLock(input);
  second();
  expect(readdirSync(queue)).toHaveLength(1);
  expect(() => acquireControlFileLock(input)).toThrow(ControlFileLockError);
  third();
  expect(readdirSync(queue)).toEqual([]);
});

test("a restarted process takes over the lock that an earlier process with its number left", () => {
  link.code = null;
  const input = { root, name: "restart", timeoutMs: 0 };
  const lock = join(root, ".restart.lock"), queue = join(root, ".restart-locks");
  acquireControlFileLock(input);
  const owner = JSON.parse(readFileSync(lock, "utf8")) as Record<string, unknown>;
  expect(() => acquireControlFileLock(input)).toThrow(ControlFileLockError);
  // Written in place, so the entry in the queue still names the same file.
  writeFileSync(lock, JSON.stringify({ ...owner, createdAt: new Date(Date.now() - process.uptime() * 1000 - 60_000).toISOString() }));
  acquireControlFileLock(input)();
  expect(existsSync(lock)).toBe(false);
  expect(readdirSync(queue)).toEqual([]);
});

describe("control-file lock without hard links", () => {
  test.each([null, "ENOTSUP"])("a workspace startup lock leaves no directory or file after release (%s)", code => {
    link.code = code;
    const before = readdirSync(root).sort();
    const input = { root, name: "amc-open", queueInRoot: true, timeoutMs: 0 };
    withControlFileLock({ ...input, operation: () => {
      expect(readdirSync(root)).toContain(".amc-open.lock");
      expect(() => withControlFileLock({ ...input, operation: () => "second" })).toThrow(ControlFileLockError);
    } });
    expect(readdirSync(root).sort()).toEqual(before);
  });

  test.each(["EPERM", "ENOTSUP"])("%s: the lock is an exclusive create, held once, released by its owner", (code) => {
    link.code = code;
    const inside = withControlFileLock({ root, name: "revocations", operation: () => {
      const owner = JSON.parse(readFileSync(lockPath, "utf8")) as { pid: number; token: string };
      expect(owner.pid).toBe(process.pid);
      expect(() => withControlFileLock({ root, name: "revocations", timeoutMs: 50, operation: () => "second holder" })).toThrow(ControlFileLockError);
      return "held";
    } });
    expect(inside).toBe("held");
    expect(existsSync(lockPath)).toBe(false);
  });

  test("another link failure is not a fallback", () => {
    link.code = "EACCES";
    expect(() => withControlFileLock({ root, name: "revocations", operation: () => "unreachable" })).toThrow(/EACCES/);
    expect(existsSync(lockPath)).toBe(false);
    link.code = null;
  });
});
