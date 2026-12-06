import { Command } from "commander";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `amc experiment packet export|verify|compare` in process: the packet file is written once, privately, with no temp
 * left behind; the size cap; the --ci exit codes (0 pass, 1 fail, 2 inconclusive, 3 unreadable). Signing and
 * verification are tested in decisionPacketSigning.test.ts and nativeDecisionComparison.test.ts.
 */
const p = vi.hoisted(() => ({
  createDecisionPacket: vi.fn(async (..._args: unknown[]) => ({ payload: { status: "pass" } as { status: string; pad?: string }, sha256: "ab".repeat(32), signature: "sig" })),
  verifyDecisionPacket: vi.fn((..._args: unknown[]) => ({ verified: true, status: "pass" as string })),
  compareDecisionPackets: vi.fn((..._args: unknown[]) => ({ arms: [] })),
  nativeComparisonHtml: vi.fn((..._args: unknown[]) => "<html>compare</html>"),
}));
vi.mock("../src/experiments/decisionPacket.js", () => ({ createDecisionPacket: p.createDecisionPacket, verifyDecisionPacket: p.verifyDecisionPacket }));
vi.mock("../src/experiments/nativeDecisionComparison.js", () => ({ compareDecisionPackets: p.compareDecisionPackets }));
vi.mock("../src/experiments/nativeComparisonHtml.js", () => ({ nativeComparisonHtml: p.nativeComparisonHtml }));

const { registerDecisionPacketCommands } = await import("../src/experiments/decisionPacketCli.js");

const root = mkdtempSync(join(tmpdir(), "amc-decision-packet-cli-"));
const file = (name: string, text: string) => {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
};
const key = file("key.pem", "PUBLIC KEY");
const reportKey = file("report.pem", "REPORT KEY");
const packetFile = file("packet.json", '{"payload":{"status":"pass"}}');
let out: string[];
const run = (...argv: string[]) => {
  const experiment = new Command().exitOverride();
  registerDecisionPacketCommands(experiment);
  return experiment.parseAsync(["packet", ...argv], { from: "user" });
};
const last = () => out.at(-1)!;

beforeEach(() => {
  out = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
  for (const fn of Object.values(p)) fn.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("packet export", () => {
  it("writes the signed record to a new private file and reports its digest", async () => {
    const dir = mkdtempSync(join(root, "export-"));
    const outFile = join(dir, "decision.json");
    await run("export", "exp-1", "--policy", "policy.json", "--out", outFile, "--agent", "agent-1");
    expect(p.createDecisionPacket).toHaveBeenCalledWith({ workspace: process.cwd(), agentId: "agent-1", experimentId: "exp-1", policyPath: "policy.json" });
    expect(JSON.parse(last())).toEqual({ out: outFile, sha256: "ab".repeat(32), status: "pass" });
    expect(JSON.parse(readFileSync(outFile, "utf8"))).toEqual({ payload: { status: "pass" }, sha256: "ab".repeat(32), signature: "sig" });
    expect(statSync(outFile).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["decision.json"]);
  });

  it("refuses to replace an existing file and leaves no temp file", async () => {
    const dir = mkdtempSync(join(root, "exists-"));
    const outFile = join(dir, "decision.json");
    writeFileSync(outFile, "keep");
    await expect(run("export", "exp-1", "--policy", "policy.json", "--out", outFile)).rejects.toThrow(/EEXIST/);
    expect(readFileSync(outFile, "utf8")).toBe("keep");
    expect(readdirSync(dir)).toEqual(["decision.json"]);
    expect(out).toEqual([]);
  });

  it("refuses a packet over 32 MiB before writing", async () => {
    p.createDecisionPacket.mockResolvedValueOnce({ payload: { status: "pass", pad: "x".repeat(32 * 1024 * 1024) }, sha256: "s", signature: "g" });
    const dir = mkdtempSync(join(root, "big-"));
    await expect(run("export", "exp-1", "--policy", "policy.json", "--out", join(dir, "big.json"))).rejects.toThrow("Decision packet exceeds 32 MiB.");
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("packet verify", () => {
  it("prints the verification and uses the decision key for the report by default", async () => {
    await run("verify", packetFile, "--key", key);
    expect(p.verifyDecisionPacket).toHaveBeenCalledWith({ payload: { status: "pass" } }, "PUBLIC KEY", "PUBLIC KEY");
    expect(JSON.parse(last())).toEqual({ verified: true, status: "pass" });
    expect(process.exitCode).toBeUndefined();
  });

  it("passes a separate report key", async () => {
    await run("verify", packetFile, "--key", key, "--report-key", reportKey);
    expect(p.verifyDecisionPacket).toHaveBeenCalledWith({ payload: { status: "pass" } }, "PUBLIC KEY", "REPORT KEY");
  });

  it("without --ci an unreadable packet throws", async () => {
    await expect(run("verify", join(root, "missing.json"), "--key", key)).rejects.toThrow();
    expect(p.verifyDecisionPacket).not.toHaveBeenCalled();
  });

  it.each([["pass", 0], ["fail", 1], ["inconclusive", 2]] as const)("--ci maps %s to exit %d", async (status, code) => {
    p.verifyDecisionPacket.mockReturnValueOnce({ verified: true, status });
    await run("verify", packetFile, "--key", key, "--ci");
    expect(process.exitCode).toBe(code);
    expect(JSON.parse(last()).status).toBe(status);
  });

  it("--ci reports a non-canonical packet as a verification error with exit 3", async () => {
    await run("verify", file("loose.json", '{ "a": 1 }'), "--key", key, "--ci");
    expect(JSON.parse(last())).toEqual({ verified: false, status: "verification-error" });
    expect(process.exitCode).toBe(3);
  });

  it("--ci reports a refused signature as exit 3", async () => {
    p.verifyDecisionPacket.mockImplementationOnce(() => { throw new Error("bad signature"); });
    await run("verify", packetFile, "--key", key, "--ci");
    expect(JSON.parse(last())).toEqual({ verified: false, status: "verification-error" });
    expect(process.exitCode).toBe(3);
  });
});

describe("packet compare", () => {
  it("prints JSON, or HTML with --html, using the given report key", async () => {
    await run("compare", "manifest.json", "--key", key, "--report-key", reportKey);
    expect(p.compareDecisionPackets).toHaveBeenCalledWith("manifest.json", "PUBLIC KEY", "REPORT KEY");
    expect(JSON.parse(last())).toEqual({ arms: [] });
    await run("compare", "manifest.json", "--key", key, "--html");
    expect(p.compareDecisionPackets).toHaveBeenLastCalledWith("manifest.json", "PUBLIC KEY", "PUBLIC KEY");
    expect(last()).toBe("<html>compare</html>");
  });

  it("refuses a missing key file", async () => {
    await expect(run("compare", "manifest.json", "--key", join(root, "nope.pem"))).rejects.toThrow();
    expect(p.compareDecisionPackets).not.toHaveBeenCalled();
    expect(existsSync(join(root, "nope.pem"))).toBe(false);
  });
});
