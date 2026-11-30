import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const scratch: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "amc-home-guard-probe-"));
  scratch.push(root);
  const operator = join(root, "operator"), owned = join(root, "owned");
  mkdirSync(operator); mkdirSync(owned);
  return { operator, owned };
}

function child(operator: string, program: string, ...paths: string[]) {
  const result = spawnSync(process.execPath, ["-e", program, ...paths], {
    encoding: "utf8",
    env: { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, AMC_HOME: process.env.AMC_HOME,
      PATH: process.env.PATH, TMPDIR: tmpdir(), AMC_TEST_EXTRA_PROTECTED_HOME: operator },
  });
  if (result.error) throw result.error;
  return result;
}

// One expected refusal in this test must leave evidence even when the parent ignores the child's exit code.
function consumeExpectedReceipt() {
  const receipt = join(process.env.AMC_GUARD_RECEIPTS_WORKSPACE!, "operator-home-write.log");
  expect(readFileSync(receipt, "utf8")).toContain("Vitest blocked a write to the operator home");
  rmSync(receipt);
}

describe("per-file operator home isolation", () => {
  it("replaces an inherited HOME and AMC_HOME before tests import product modules", () => {
    const root = process.env.AMC_GUARD_RECEIPTS_WORKSPACE!;
    expect(process.env.HOME).toBe(join(root, "home"));
    expect(process.env.USERPROFILE).toBe(process.env.HOME);
    expect(process.env.AMC_HOME).toBe(join(root, "amc-home"));
    if (process.platform !== "win32") {
      for (const directory of [root, process.env.HOME!, process.env.AMC_HOME!]) expect(statSync(directory).mode & 0o777).toBe(0o700);
    }
  });

  it("honours a test's explicit AMC_HOME and passes the current value to a child", () => {
    const { owned } = fixture();
    vi.stubEnv("AMC_HOME", owned);
    const result = spawnSync(process.execPath, ["-p", "process.env.AMC_HOME"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(owned);
  });

  it.each([
    ['writeFileSync', "fs.writeFileSync(target, 'changed')"],
    ['openSync', "fs.closeSync(fs.openSync(target, 'a'))"],
    ['open with numeric flags', "fs.closeSync(fs.openSync(target, fs.constants.O_CREAT | fs.constants.O_RDWR))"],
    ['readFile with truncating flags', "fs.readFileSync(target, { flag: 'w' })"],
    ['promise read with truncating flags', "await fs.promises.readFile(target, { flag: 'w' })"],
    ['promise write', "await fs.promises.writeFile(target, 'changed')"],
    ['rename destination', "fs.renameSync(source, target)"],
    ['copy destination', "fs.copyFileSync(source, target)"],
    ['write stream', "fs.createWriteStream(target).end('changed')"],
  ])("blocks %s before the system call, even if a Node child catches the failure", (_name, operation) => {
    const { operator, owned } = fixture(), source = join(owned, "source"), target = join(operator, "probe");
    writeFileSync(source, "preserved");
    const result = child(operator, `const fs = require('node:fs'); const [source, target] = process.argv.slice(1);
      (async () => { try { ${operation}; } catch (error) { console.log(error.code); } })();`, source, target);
    expect(result.stdout.trim()).toBe("AMC_TEST_HOME_WRITE");
    expect(result.status).toBe(1);
    consumeExpectedReceipt();
    expect(existsSync(target)).toBe(false);
    expect(readFileSync(source, "utf8")).toBe("preserved");
  });

  it("protects a grandchild of a clean-env async Node child and preserves its sealed environment", async () => {
    const { operator } = fixture(), target = join(operator, "probe");
    const inner = "try { require('node:fs').writeFileSync(process.argv[1], 'changed'); } catch (e) { console.log(e.code); }";
    const outer = `const child = require('node:child_process').spawnSync(process.execPath, ['-e', process.argv[1], process.argv[2]], { encoding: 'utf8', env: process.env });
      console.log(JSON.stringify({ status: child.status, output: child.stdout.trim(), loader: process.env.NODE_OPTIONS ?? null }));`;
    const launched = spawn(process.execPath, ["-e", outer, inner, target], {
      env: { HOME: process.env.HOME, AMC_HOME: process.env.AMC_HOME, AMC_TEST_EXTRA_PROTECTED_HOME: operator },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    launched.stdout.on("data", chunk => { output += chunk; });
    const status = await new Promise<number | null>((done, fail) => { launched.once("error", fail); launched.once("close", done); });
    expect(status).toBe(0);
    expect(JSON.parse(output)).toEqual({ status: 1, output: "AMC_TEST_HOME_WRITE", loader: null });
    expect(existsSync(target)).toBe(false);
    consumeExpectedReceipt();
  });

  it("guards the worker's named builtin import and reports a caught refusal during teardown", () => {
    const { operator, owned } = fixture(), target = join(operator, "worker-probe");
    const require = createRequire(import.meta.url), module = require.resolve("./setup/operatorHomeWriteGuard.cjs");
    const guard = require(module).install({ receipt: join(owned, "receipt"), protectedRoots: [operator], allowedRoots: [] }, module);
    try {
      expect(() => writeFileSync(target, "changed")).toThrow("Vitest blocked a write");
      expect(() => guard.assertNoHomeWrite()).toThrow("Vitest blocked a write");
      expect(existsSync(target)).toBe(false);
    } finally { guard.restore(); }
  });

  it("restores the exact fs and child process methods and removes its exit listener", () => {
    const { operator, owned } = fixture();
    const module = createRequire(import.meta.url).resolve("./setup/operatorHomeWriteGuard.cjs");
    const result = child(operator, `const fs = require('node:fs'), cp = require('node:child_process');
      const before = [fs.openSync, fs.promises.writeFile, cp.spawnSync, cp.execFileSync, cp.ChildProcess.prototype.spawn, process.listenerCount('exit')];
      const guard = require(process.argv[1]).install({ receipt: process.argv[2], protectedRoots: [], allowedRoots: [] }, process.argv[1]);
      guard.restore();
      const after = [fs.openSync, fs.promises.writeFile, cp.spawnSync, cp.execFileSync, cp.ChildProcess.prototype.spawn, process.listenerCount('exit')];
      console.log(before.every((value, i) => value === after[i]));`, module, join(owned, "unused-receipt"));
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("true");
  });

  it("lets a link onto a lock file go ahead when another process removes that file between the guard's two looks", () => {
    // A concurrent writer released its lock right after the guard saw it: the guard's own realpath then failed with
    // ENOENT before the link ran, and the product's lock took that as fatal (runtimeFirewall concurrent writers).
    const { operator, owned } = fixture(), contender = join(owned, "contender.json"), lock = join(owned, ".policy.lock");
    writeFileSync(contender, "{}"); writeFileSync(lock, "held by another writer");
    const module = createRequire(import.meta.url).resolve("./setup/operatorHomeWriteGuard.cjs");
    const result = child(operator, `const fs = require('node:fs'); const [module, receipt, contender, lock] = process.argv.slice(1);
      require(module).install({ receipt, protectedRoots: [], allowedRoots: [] }, module);
      const lstat = fs.lstatSync; let released = false;
      fs.lstatSync = (p, ...rest) => {
        const seen = lstat(p, ...rest);
        if (p === lock && !released) { released = true; fs.unlinkSync(p); }
        return seen;
      };
      try { fs.linkSync(contender, lock); console.log(released ? "linked after release" : "not raced"); } catch (error) { console.log(error.code); }`,
    module, join(owned, "unused-receipt"), contender, lock);
    expect(result.stdout.trim()).toBe("linked after release");
    expect(result.status).toBe(0);
    expect(statSync(lock).ino).toBe(statSync(contender).ino);
  });

  it("refuses a write through a directory alias and permits a similarly named sibling", () => {
    const { operator, owned } = fixture(), alias = join(owned, "alias"), target = join(operator, "probe");
    symlinkSync(operator, alias, process.platform === "win32" ? "junction" : "dir");
    const sibling = operator + "-sibling";
    const result = child(operator, `const fs = require('node:fs'); fs.writeFileSync(process.argv[2], 'ok');
      try { fs.writeFileSync(process.argv[1], 'changed'); } catch (error) { console.log(error.code); }`, join(alias, "probe"), sibling);
    expect(readFileSync(sibling, "utf8")).toBe("ok");
    expect(result.stdout.trim()).toBe("AMC_TEST_HOME_WRITE");
    expect(result.status).toBe(1);
    consumeExpectedReceipt();
    expect(existsSync(target)).toBe(false);
  });
});
