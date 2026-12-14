import { describe, expect, test } from "vitest";
import { chmodSync, linkSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createLoginThrottle, createSigningThrottle } from "../src/studio/loginThrottle.js";

// LIVE-RUNTIME-04 (D-R5): the hard refusal is per (username, address); per username only a delay, never a refusal.
function clock(start = 1_000_000): { now: () => number; advance: (ms: number) => void } {
  let at = start;
  return { now: () => at, advance: (ms) => { at += ms; } };
}

describe("login throttle", () => {
  test.each([false, true])("a full counter store preserves active limits and recovers after expiry (persistent=%s)", persistent => {
    const time = clock();
    const directory = persistent ? mkdtempSync(join(tmpdir(), "amc-login-capacity-")) : undefined;
    const open = () => createLoginThrottle({ directory, now: time.now, windowMs: 2000, maxPairFailures: 1, capacity: 2 });
    let throttle = open();
    throttle.fail("alice", "192.0.2.1", true);
    time.advance(500);
    throttle.fail("bob", "192.0.2.2", true);
    // A failure may arrive after another request has occupied the last slot.
    throttle.fail("pat", "192.0.2.3", true);
    if (persistent) throttle = open();
    expect(throttle.check("alice", "192.0.2.1")).toMatchObject({ allowed: false, firstRefusal: true });
    expect(throttle.check("pat", "192.0.2.3")).toMatchObject({ allowed: false, firstRefusal: false, retryAfterSeconds: 2 });
    time.advance(1501);
    expect(throttle.check("pat", "192.0.2.3").allowed).toBe(true);
    expect(throttle.check("bob", "192.0.2.2").allowed).toBe(false);
  });
  test("persistent counters expire, keep the first-refusal marker, and store no raw user or address", () => {
    const directory = mkdtempSync(join(tmpdir(), "amc-failure-windows-"));
    const time = clock();
    const open = () => createLoginThrottle({ directory, now: time.now, maxPairFailures: 2, windowMs: 5000 });
    const name = "private-sample-person", ip = "192.0.2.121";
    open().fail(name, ip, true);
    open().fail(name.toUpperCase(), ip, true);
    expect(open().check(name, ip)).toMatchObject({ allowed: false, firstRefusal: true, retryAfterSeconds: 5 });
    time.advance(3000);
    expect(open().check(name, ip)).toMatchObject({ allowed: false, firstRefusal: false, retryAfterSeconds: 2 });
    const file = join(directory, "login-windows.sqlite");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    for (const item of [name, ip]) expect(readFileSync(file).includes(item)).toBe(false);
    time.advance(2001);
    expect(open().check(name, ip)).toEqual({ allowed: true, delayMs: 0 });
    open().fail(name, ip, true);
    open().succeed(name, ip);
    open().fail(name, ip, true);
    expect(open().check(name, ip).allowed).toBe(true);
  });
  test("two processes count failures in the same window without lost updates", async () => {
    const directory = mkdtempSync(join(tmpdir(), "amc-failure-processes-"));
    const source = new URL("../src/studio/loginThrottle.ts", import.meta.url).href;
    const code = `import { createLoginThrottle } from ${JSON.stringify(source)};
      const window = createLoginThrottle({ directory: process.argv[1] });
      for (let i = 0; i < 5; i++) window.fail("operator", "192.0.2.5", true);`;
    const write = () => promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code, directory]);
    await Promise.all([write(), write()]);
    expect(createLoginThrottle({ directory }).check("operator", "192.0.2.5").allowed).toBe(false);
  }, 30_000);
  test("a damaged, linked or overexposed counter file refuses admission without clearing it", () => {
    const directory = mkdtempSync(join(tmpdir(), "amc-failure-damage-"));
    const file = join(directory, "login-windows.sqlite");
    const check = () => createLoginThrottle({ directory }).check("person", "192.0.2.121");
    writeFileSync(file, "invalid counter file", { mode: 0o600 });
    expect(check).toThrow();
    if (process.platform !== "win32") {
      chmodSync(file, 0o644);
      expect(check).toThrow(/private/);
      chmodSync(file, 0o600);
    }
    linkSync(file, join(directory, "elsewhere"));
    expect(check).toThrow(/link/);
    expect(readFileSync(file, "utf8")).toBe("invalid counter file");
  });
  test("10 failures from one address refuse that pair with a Retry-After that counts down the window", () => {
    const time = clock();
    const throttle = createLoginThrottle({ now: time.now });
    for (let i = 0; i < 9; i += 1) throttle.fail("owner", "10.0.0.1", true);
    expect(throttle.check("owner", "10.0.0.1")).toEqual({ allowed: true, delayMs: 0 });
    throttle.fail("owner", "10.0.0.1", true);
    const error = "too many failed logins for this account from this address";
    expect(throttle.check("owner", "10.0.0.1")).toEqual({ allowed: false, retryAfterSeconds: 900, firstRefusal: true, error });
    time.advance(60_000);
    expect(throttle.check("owner", "10.0.0.1")).toEqual({ allowed: false, retryAfterSeconds: 840, firstRefusal: false, error });
  });

  test("the same username from another address is allowed", () => {
    const throttle = createLoginThrottle({ now: clock().now });
    for (let i = 0; i < 10; i += 1) throttle.fail("owner", "10.0.0.1", true);
    expect(throttle.check("owner", "10.0.0.2")).toEqual({ allowed: true, delayMs: 0 });
  });

  test("30 failures across addresses delay every address by 2 s and never refuse one", () => {
    const throttle = createLoginThrottle({ now: clock().now });
    for (let i = 0; i < 30; i += 1) throttle.fail("owner", `10.0.${i}.1`, true);
    expect(throttle.check("owner", "192.0.2.50")).toEqual({ allowed: true, delayMs: 2_000 });
    expect(throttle.check("owner", "10.0.0.1")).toEqual({ allowed: true, delayMs: 2_000 });
    expect(throttle.check("someone-else", "10.0.0.1")).toEqual({ allowed: true, delayMs: 0 });
  });

  test("a success resets its pair", () => {
    const throttle = createLoginThrottle({ now: clock().now });
    for (let i = 0; i < 9; i += 1) throttle.fail("owner", "10.0.0.1", true);
    throttle.succeed("owner", "10.0.0.1");
    for (let i = 0; i < 9; i += 1) throttle.fail("owner", "10.0.0.1", true);
    expect(throttle.check("owner", "10.0.0.1").allowed).toBe(true);
    throttle.fail("owner", "10.0.0.1", true);
    expect(throttle.check("owner", "10.0.0.1").allowed).toBe(false);
  });

  test("the window expires", () => {
    const time = clock();
    const throttle = createLoginThrottle({ now: time.now });
    for (let i = 0; i < 30; i += 1) throttle.fail("owner", "10.0.0.1", true);
    expect(throttle.check("owner", "10.0.0.1").allowed).toBe(false);
    time.advance(15 * 60_000);
    expect(throttle.check("owner", "10.0.0.1")).toEqual({ allowed: true, delayMs: 0 });
  });

  // SR-2: on an address that may be a proxy's own (shared by everyone behind it), a pair refusal would lock every client
  // out, so it only delays. SR-1: there failures from such addresses refuse at 30, so rotating them buys no extra
  // guesses; an attempt from an address that stands for one client is never refused by them.
  test("on a shared (untrusted) address the pair only delays and untrusted failures refuse", () => {
    const throttle = createLoginThrottle({ now: clock().now });
    for (let i = 0; i < 10; i += 1) throttle.fail("owner", "10.0.0.1", false);
    expect(throttle.check("owner", "10.0.0.1", false)).toEqual({ allowed: true, delayMs: 2_000 });
    expect(throttle.check("owner", "10.0.0.1", true), "the same pair on a trusted address refuses").toMatchObject({ allowed: false });
    for (let i = 0; i < 20; i += 1) throttle.fail("owner", `10.1.${i}.1`, false);
    expect(throttle.check("owner", "192.0.2.50", false)).toEqual({ allowed: false, retryAfterSeconds: 900, firstRefusal: true, error: "too many failed logins for this account" });
    expect(throttle.check("owner", "192.0.2.50", true), "an untrusted flood does not lock out a trusted-address user").toEqual({ allowed: true, delayMs: 2_000 });
  });

  // SR-11: the untrusted refusal counted failures from every source, so failures from trusted addresses (an attacker
  // behind the named proxy, or a user's own typos) locked the account for everyone on an untrusted address.
  test("failures from trusted addresses never trip the untrusted refusal; the username cap only delays there", () => {
    const throttle = createLoginThrottle({ now: clock().now });
    for (let i = 0; i < 40; i += 1) throttle.fail("owner", `10.2.${i}.1`, true);
    expect(throttle.check("owner", "192.0.2.60", false)).toEqual({ allowed: true, delayMs: 2_000 });
    for (let i = 0; i < 29; i += 1) throttle.fail("owner", `10.3.${i}.1`, false);
    expect(throttle.check("owner", "192.0.2.60", false).allowed, "29 untrusted failures do not refuse").toBe(true);
    throttle.fail("owner", "10.3.99.1", false);
    expect(throttle.check("owner", "192.0.2.60", false).allowed, "the 30th does").toBe(false);
  });

  // SR-11, coordinator correction: behind a same-host proxy AMC does not trust, every outside client arrives from loopback,
  // so exempting loopback gave unlimited guesses. Loopback keeps a refusing window of its own in both modes (127.0.0.1
  // and ::1 share it), and failures from other untrusted addresses neither feed nor trip it, nor it theirs.
  test("loopback keeps a finite refusing window of its own, in both modes", () => {
    const throttle = createLoginThrottle({ now: clock().now });
    for (let i = 0; i < 9; i += 1) throttle.fail("owner", i % 2 === 0 ? "127.0.0.1" : "::1", false);
    expect(throttle.check("owner", "127.0.0.1", false)).toEqual({ allowed: true, delayMs: 0 });
    throttle.fail("owner", "::1", false);
    expect(throttle.check("owner", "127.0.0.1", false)).toEqual({ allowed: false, retryAfterSeconds: 900, firstRefusal: true,
      error: "too many failed logins for this account from this address" });
    expect(throttle.check("owner", "::1", true), "the same window when no proxy is involved").toMatchObject({ allowed: false });
    expect(throttle.check("owner", "192.0.2.80", true), "a trusted address elsewhere is not locked").toEqual({ allowed: true, delayMs: 0 });
    for (let i = 0; i < 30; i += 1) throttle.fail("owner", "127.0.0.1", false);
    expect(throttle.check("owner", "192.0.2.81", false), "loopback failures never feed the untrusted count").toEqual({ allowed: true, delayMs: 2_000 });
    const flooded = createLoginThrottle({ now: clock().now });
    for (let i = 0; i < 30; i += 1) flooded.fail("owner", `10.4.${i}.1`, false);
    expect(flooded.check("owner", "192.0.2.70", false).allowed, "the untrusted flood refuses other untrusted addresses").toBe(false);
    expect(flooded.check("owner", "127.0.0.1", false), "but not loopback, whose window is its own").toEqual({ allowed: true, delayMs: 2_000 });
  });

  test("usernames are compared trimmed and case-insensitively", () => {
    const throttle = createLoginThrottle({ now: clock().now });
    for (let i = 0; i < 10; i += 1) throttle.fail(i % 2 === 0 ? "Owner" : " owner ", "10.0.0.1", true);
    expect(throttle.check("OWNER", "10.0.0.1").allowed).toBe(false);
  });
});

describe("signing throttle (review M3-1/M3-2)", () => {
  test("refuses a session after five failures and the user after ten, apart from the login throttle, and reopens after the window", () => {
    let at = 0;
    const t = createSigningThrottle({ now: () => at });
    for (let i = 1; i <= 5; i++) expect(t.fail("u1", "s1", "apr_1")).toBe(i);
    expect(t.check("u1", "s1")).toEqual({ allowed: false, retryAfterSeconds: 900, firstRefusal: true, error: "too many failed signing attempts in this session" });
    expect(t.check("u1", "s1")).toMatchObject({ allowed: false, firstRefusal: false });
    expect(t.check("u1", "s2")).toEqual({ allowed: true });
    expect(t.check("u2", "s1")).toEqual({ allowed: true });
    for (let i = 0; i < 5; i++) t.fail("u1", "s2", "apr_2");
    expect(t.check("u1", "s3")).toMatchObject({ allowed: false, error: "too many failed signing attempts for this account" });
    // A success counts what it followed on that request, then clears it and the session's window (not the account's).
    expect(t.succeed("u1", "s1", "apr_1")).toBe(5);
    expect(t.succeed("u1", "s1", "apr_1")).toBe(0);
    expect(t.check("u1", "s1")).toMatchObject({ allowed: false, error: "too many failed signing attempts for this account" });
    at += 15 * 60_000;
    expect(t.check("u1", "s3")).toEqual({ allowed: true });
  });
});
