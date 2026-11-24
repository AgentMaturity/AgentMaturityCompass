import { execFileSync } from "node:child_process";
import { constants, lstatSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, symlinkSync, truncateSync, writeFileSync,
  type BigIntStats, type Stats } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readContained } from "../src/utils/containedFs.js";
import { latestDisplayRun, latestVerifiedRun, loadRunReport, resolveRunReport, latestRunSummary } from "../src/diagnostic/runReportResolution.js";
import { agentLastStatus } from "../src/studio/agentLastStatus.js";
import { collectPublicLeaderboardEntries } from "../src/benchmarks/publicLeaderboard.js";
import { capturePassportBadgeBeforeDefault } from "../src/passport/passportInputs.js";
import { captureOrgFiles } from "../src/org/preparedOrgPairs.js";
import { benchExportsDir } from "../src/bench/benchPolicyStore.js";
import { defaultInstalledPluginsLock } from "../src/plugins/pluginStore.js";
import { writeSealedReport } from "./helpers/sealedRun.js";
import { initWorkspace } from "../src/workspace.js";
import { lockVault } from "../src/vault/vault.js";

const guard = vi.hoisted(() => ({
  file: "", fixture: "", attempts: [] as string[], staleStat: null as BigIntStats | null,
  listed: null as Stats | null, leaf: null as Stats | null, cacheHits: 0, opened: -1, readStarted: false, flags: [] as number[]
}));

// A deterministic prior metadata snapshot exercises the selected-file reread, without a live filesystem race.
function cachedStat(file: unknown, options: { bigint?: boolean } | undefined) {
  if (file !== guard.file || !options?.bigint || !guard.staleStat) return null;
  guard.cacheHits++;
  const stat = guard.staleStat;
  guard.staleStat = null;
  return stat;
}

// A legacy or weakened reader stops at this boundary. No test opens a pipe, follows a fixture link,
// reads oversized data or enumerates an external directory to demonstrate an incorrect result.
vi.mock("node:fs", async (importActual) => {
  const fs = await importActual<typeof import("node:fs")>();
  const stop = (operation: string): never => { guard.attempts.push(operation); throw new Error("Guard stopped unsafe fixture access"); };
  const readFileSync = ((...args: Parameters<typeof fs.readFileSync>) => {
    if (args[0] === guard.file) stop("unbounded pathname read");
    return fs.readFileSync(...args);
  }) as typeof fs.readFileSync;
  const openSync: typeof fs.openSync = (file, flags, mode) => {
    if (file !== guard.file) return fs.openSync(file, flags, mode);
    const required = fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
    if (typeof flags !== "number" || (flags & required) !== required) return stop("unsafe open flags");
    if (["pipe", "leaf link", "parent link", "device"].includes(guard.fixture)) return stop("unsafe fixture open");
    if (guard.fixture === "refused reopen" && guard.flags.length === 1) throw new Error("Report changed after selection");
    guard.flags.push(flags);
    const fd = fs.openSync(file, flags, mode);
    guard.opened = fd;
    return fd;
  };
  const readSync = ((...args: [number, Buffer, number, number, number | null]) => {
    const [fd, buffer, offset, length, position] = args;
    if (fd !== guard.opened) return fs.readSync(...args);
    if (guard.fixture === "sparse") stop("oversized read");
    guard.readStarted = true;
    return fs.readSync(fd, buffer, offset, guard.fixture === "short reads" ? Math.min(2, length) : length, position);
  }) as typeof fs.readSync;
  const fstatSync = ((fd, options) => {
    const stat = fs.fstatSync(fd, options);
    return fd === guard.opened && guard.readStarted && guard.fixture === "changed size" ? { ...stat, size: Number(stat.size) + 1 } : stat;
  }) as typeof fs.fstatSync;
  const closeSync: typeof fs.closeSync = fd => {
    if (fd === guard.opened) guard.opened = -1;
    return fs.closeSync(fd);
  };
  const statSync = ((file, options) => cachedStat(file, options) ?? fs.statSync(file, options)) as typeof fs.statSync;
  const lstatSync = ((file, options) => {
    if (guard.file && file === dirname(guard.file) && guard.fixture === "parent link" && guard.staleStat) return guard.listed;
    if (file === guard.file && guard.staleStat && !options?.bigint && guard.leaf) return guard.leaf;
    if (file === guard.file && guard.fixture === "device" && !options?.bigint) return { ...guard.listed, isSymbolicLink: () => false, isFile: () => false };
    return cachedStat(file, options) ?? fs.lstatSync(file, options);
  }) as typeof fs.lstatSync;
  const readdirSync = ((file, ...options: []) => {
    if (guard.file && file === dirname(guard.file) && guard.fixture === "parent link") {
      if (guard.staleStat) return [basename(guard.file)];
      return stop("linked directory listing");
    }
    return fs.readdirSync(file, ...options);
  }) as typeof fs.readdirSync;
  const wrapped = { ...fs, readFileSync, openSync, readSync, fstatSync, closeSync, statSync, lstatSync, readdirSync };
  return { ...wrapped, default: wrapped };
});

const hazards = ["pipe", "leaf link", "parent link", "sparse", "device"] as const;
type Hazard = typeof hazards[number];
const report = { runId: "report", ts: 1000, agentId: "agent-x", status: "VALID" };
let root: string, workspace: string, dir: string, file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-report-reader-"));
  workspace = join(root, "workspace");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "bounded-reader-fixture");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  dir = join(workspace, ".amc", "agents", report.agentId, "runs");
  file = writeSealedReport(workspace, dir, report.runId, report);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10_000);
});
afterEach(() => {
  Object.assign(guard, { file: "", fixture: "", attempts: [], staleStat: null, listed: null, leaf: null, cacheHits: 0, opened: -1, readStarted: false, flags: [] });
  vi.restoreAllMocks();
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function installFixture(kind: Hazard, cached: boolean): void {
  guard.listed = lstatSync(dir);
  if (cached) { guard.leaf = lstatSync(file); guard.staleStat = lstatSync(file, { bigint: true }); }
  if (kind === "sparse") {
    truncateSync(file, 64 * 1024 * 1024);
  } else if (kind === "parent link") {
    rmSync(dir, { recursive: true });
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, basename(file)), "harmless fixture");
    symlinkSync(outside, dir, "dir");
  } else if (kind !== "device") {
    rmSync(file);
    if (kind === "pipe") execFileSync("/usr/bin/mkfifo", [file], { timeout: 1000 });
    else {
      const outside = join(root, "outside.json");
      writeFileSync(outside, "harmless fixture");
      symlinkSync(outside, file);
    }
  }
  guard.file = file;
  guard.fixture = kind;
}

describe.each(["initial scan", "cached selected report"])("%s", path => {
  // Windows may lack mkfifo and symlink creation privileges. Its device-metadata and sparse-file cases still run.
  it.each(process.platform === "win32" ? hazards.filter(kind => kind === "sparse" || kind === "device") : hazards)("refuses a %s before unsafe filesystem access", kind => {
    const cached = path === "cached selected report";
    if (cached) expect(latestVerifiedRun(workspace, report.agentId).run).toMatchObject(report);
    installFixture(kind, cached);
    const result = latestVerifiedRun(workspace, report.agentId);
    expect(guard.attempts).toEqual([]);
    expect(result.run).toBeNull();
    expect(result.blocking).toEqual([{ file: kind === "parent link" ? dir : file, ts: null, tampered: true }]);
    if (cached) expect(guard.cacheHits).toBe(1);
  }, 5000);
});

it("opens honest reports with no-follow and non-blocking flags on fresh and cached reads", () => {
  guard.file = file;
  for (const _pass of [1, 2]) {
    guard.flags.length = 0;
    expect(latestVerifiedRun(workspace, report.agentId)).toMatchObject({ run: report, blocking: [] });
    expect(guard.flags).toEqual([constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK]);
  }
  expect(guard.attempts).toEqual([]);
});

it("rechecks the digest of cached bytes before returning a report", () => {
  expect(latestVerifiedRun(workspace, report.agentId).run).toMatchObject(report);
  guard.staleStat = lstatSync(file, { bigint: true });
  writeFileSync(file, JSON.stringify({ ...report, ts: 9999, runSealSig: "changed" }));
  guard.file = file;
  expect(latestVerifiedRun(workspace, report.agentId)).toEqual({ run: null, blocking: [{ file, ts: 9999, tampered: true }] });
  expect(guard.cacheHits).toBe(1);
  expect(guard.attempts).toEqual([]);
});

it("re-verifies changed bytes that still encode the same signed report", () => {
  const original = latestVerifiedRun(workspace, report.agentId).run;
  expect(original).toMatchObject(report);
  guard.staleStat = lstatSync(file, { bigint: true });
  writeFileSync(file, JSON.stringify(original, null, 2) + "\n");
  guard.file = file;
  expect(latestVerifiedRun(workspace, report.agentId)).toEqual({ run: original, blocking: [] });
  expect(guard.cacheHits).toBe(1);
  expect(guard.flags).toHaveLength(2);
});

it("resolves the latest sealed display and run prefixes across regular candidates", () => {
  const newer = { ...report, runId: "report-new", ts: 2000 };
  writeSealedReport(workspace, dir, newer.runId, newer);
  expect(latestDisplayRun(workspace, report.agentId)).toMatchObject({ report: newer, verified: true });
  expect(resolveRunReport(workspace, "report-n", report.agentId)).toMatchObject({ report: newer, resolvedBy: "prefix", sealVerified: true });
  expect(() => resolveRunReport(workspace, "rep", report.agentId)).toThrow(/ambiguous; matched 2 runs/);
});

it.skipIf(process.platform === "win32")("keeps exact and latest display reads inside the same boundary", () => {
  installFixture("leaf link", false);
  expect(() => loadRunReport(workspace, report.runId, report.agentId)).toThrow();
  expect(() => resolveRunReport(workspace, "latest", report.agentId)).toThrow();
  expect(latestRunSummary(workspace, report.agentId)).toBeNull();
  expect(guard.attempts).toEqual([]);
});

it("finishes short reads of an exact-limit regular file", () => {
  writeFileSync(file, "1234");
  guard.file = file;
  guard.fixture = "short reads";
  expect(readContained(workspace, ".amc/agents/agent-x/runs/report.json", 4).toString()).toBe("1234");
});

it("refuses a size change reported after reading the descriptor", () => {
  guard.file = file;
  guard.fixture = "changed size";
  expect(latestVerifiedRun(workspace, report.agentId)).toEqual({ run: null, blocking: [{ file, ts: null, tampered: true }] });
});

it("uses the bounded reader again when Studio opens the selected report", () => {
  guard.file = file;
  expect(agentLastStatus(workspace, report.agentId).latestRun).toMatchObject({ runId: report.runId, sealVerified: true });
  expect(guard.flags).toHaveLength(2);
  guard.flags.length = 0;
  guard.fixture = "refused reopen";
  expect(agentLastStatus(workspace, report.agentId)).toEqual({ agentId: report.agentId, latestRun: null });
  expect(guard.attempts).toEqual([]);
});

it.each(process.platform === "win32" ? ["sparse"] as const : ["sparse", "pipe", "leaf link", "parent link"] as const)(
  "omits an unsafe %s from the leaderboard", kind => {
    installFixture(kind, false);
    expect(collectPublicLeaderboardEntries({ workspace })).toEqual([]);
    expect(guard.attempts).toEqual([]);
  },
);

it("reads signed publication snapshots through a bounded descriptor", () => {
  guard.file = file;
  expect(captureOrgFiles([file]).members[0]?.bytes?.toString()).toContain('"runId"');
  expect(guard.flags).toHaveLength(1);
  truncateSync(file, 128 * 1024 * 1024 + 1);
  guard.fixture = "sparse";
  expect(() => captureOrgFiles([file])).toThrow(/bounded regular file/);
  expect(guard.attempts).toEqual([]);
});

it("opens the passport's installed plugin lock without following its path", () => {
  const lock = join(workspace, ".amc", "plugins", "installed.lock.json");
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, JSON.stringify(defaultInstalledPluginsLock(workspace)));
  guard.file = lock;
  expect(capturePassportBadgeBeforeDefault(workspace, report.agentId)).toBeTypeOf("function");
  expect(guard.attempts).toEqual([]);
});

it.skipIf(process.platform === "win32")("refuses a passport snapshot selected through a directory outside the workspace", () => {
  const exports = benchExportsDir(workspace), outside = join(root, "outside");
  rmdirSync(exports);
  mkdirSync(outside);
  writeFileSync(join(outside, "fixture.amcbench"), "synthetic archive");
  symlinkSync(outside, exports, "dir");
  guard.file = join(exports, "fixture.amcbench");
  guard.fixture = "parent link";
  expect(() => capturePassportBadgeBeforeDefault(workspace, report.agentId)).toThrow(/symlink|outside the workspace/);
  expect(guard.attempts).toEqual([]);
});
