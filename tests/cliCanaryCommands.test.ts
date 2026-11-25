import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerCanaryCommands } from "../src/cli-canary-commands.js";
import { manifestDigest } from "../src/lifecycle/versionManifest.js";
import { cleanupGovernanceFixtures } from "./governor/governanceFixture.js";
import { baseline, candidate, owner } from "./lifecycle/canaryFixture.js";

/** HP-42 `amc audit monitoring canary|drift|shadow` option checks, output and escaping, run in-process. */
afterEach(() => {
  cleanupGovernanceFixtures();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

const CANDIDATE = manifestDigest(candidate), BASELINE = manifestDigest(baseline);

async function run(workspace: string, args: readonly string[]) {
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  const out: string[] = [], err: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((line: string) => { out.push(line); });
  const error = vi.spyOn(console, "error").mockImplementation((line: string) => { err.push(line); });
  process.exitCode = undefined;
  const program = new Command().exitOverride();
  registerCanaryCommands(program.command("monitoring"));
  await program.parseAsync(["monitoring", ...args], { from: "user" });
  log.mockRestore(); error.mockRestore();
  const code = process.exitCode;
  process.exitCode = undefined;
  return { out: out.join("\n"), err: err.join("\n"), code };
}

const plan = (tokenFile: string, extra: readonly string[] = []) => ["canary", "plan", "--agent", "default", "--candidate", CANDIDATE, "--baseline", BASELINE,
  "--max-duration-hours", "2", "--start", new Date(Date.now() - 60_000).toISOString(), "--session-token-file", tokenFile, ...extra];

describe("canary plan options", () => {
  it("refuses malformed options in words before planning", async () => {
    const { workspace, tokenFile } = await owner();
    const refused = async (extra: readonly string[], replace?: [string, string]) => {
      const args = plan(tokenFile, extra).map(value => (replace && value === replace[0] ? replace[1] : value));
      const result = await run(workspace, args);
      expect(result.code).toBe(1);
      return result.err;
    };
    expect(await refused(["--percent", "5.5"])).toBe("--percent must be a whole number.");
    expect(await refused(["--max-sessions", "-1"])).toBe("--max-sessions must be a whole number.");
    expect(await refused([], [CANDIDATE, "sha256:abc"])).toBe("--candidate must be a version digest such as sha256:<64 hex>.");
    expect(await refused([], ["2", "0"])).toBe("--max-duration-hours must be a positive number.");
    expect(await refused(["--stop", "turnErrorRate"])).toBe("--stop takes <signal>=<largest allowed increase between 0 and 1>, such as guardDenialRate=0.05.");
    expect(await refused(["--stop", "turnErrorRate=1.5"])).toMatch(/^--stop takes/);
    expect(await refused(["--percent", "5", "--stop", "madeUpRate=0.1"])).toMatch(/^--stop names a signal AMC does not measure, or gives more than 32 conditions\. Signals: guardDenialRate/);
    expect(await refused(["--percent", "0"])).toBe("--percent must be a whole number from 1 to 100.");
    expect(await refused(["--shadow", "--shadow-max-runs", "x"])).toBe("--shadow-max-runs must be a whole number.");
    expect((await run(workspace, ["canary", "status", "--agent", "default"])).out).toBe("No canary for default.");
  });
});

describe("canary commands", () => {
  it("plans, reports status with drift, holds with an escaped reason, promotes and refuses a later rollback", async () => {
    const { workspace, tokenFile } = await owner();
    const planned = await run(workspace, plan(tokenFile, ["--percent", "25", "--max-sessions", "10", "--stop", "toolShare:WRITE=0.2"]));
    expect(planned.code).toBeUndefined();
    expect(planned.out).toContain(`Candidate ${CANDIDATE} (approval `);
    expect(planned.out).toContain("Candidate share 25% of new sessions, at most 10 candidate sessions.");
    expect(planned.out).toContain("Stop when the candidate exceeds the baseline by more than: toolShare:WRITE 0.2.");
    expect(planned.out).toContain("Shadow runs off.");
    const status = await run(workspace, ["canary", "status", "--agent", "default"]);
    expect(status.out).toMatch(/is active \(last change plan by /);
    expect(status.out).toContain("turnErrorRate: insufficient data (0/0 vs 0/0)");
    expect(status.out).toContain("Not recorded: nothing tripped. Use drift report --canary to record one.");
    const held = await run(workspace, ["canary", "hold", "--agent", "default", "--session-token-file", tokenFile, "--reason", "\u001b[31mred\u0007"]);
    expect(held.out).toContain("Reason: \\u001b[31mred\\u0007");
    expect(held.out).not.toContain("\u001b");
    const promoted = await run(workspace, ["canary", "promote", "--agent", "default", "--session-token-file", tokenFile, "--json"]);
    expect(JSON.parse(promoted.out)).toMatchObject({ sequence: 3, change: { change: "promote", status: "promoted", automatic: false } });
    expect((await run(workspace, ["canary", "status", "--agent", "default", "--json"])).out).toContain("\"status\": \"promoted\"");
    const rollback = await run(workspace, ["canary", "rollback", "--agent", "default", "--session-token-file", tokenFile]);
    expect([rollback.code, rollback.err]).toEqual([1, "A canary that is promoted cannot be changed with rollback."]);
    const shadow = await run(workspace, ["shadow", "status", "--agent", "default"]);
    expect(shadow.out).toBe("Shadow runs off (caps 0 runs, 0 tokens).\nShadow runs used 0, tokens charged 0.");
  });
});

describe("drift report command", () => {
  it("keeps --canary apart from windows, needs all four window bounds, and signs a window report", async () => {
    const { workspace, tokenFile } = await owner();
    expect((await run(workspace, plan(tokenFile, ["--percent", "50"]))).code).toBeUndefined();
    const drift = (extra: readonly string[]) => run(workspace, ["drift", "report", "--agent", "default", ...extra]);
    expect((await drift(["--canary", "--since", ""])).err).toBe("--canary takes its windows and versions from the plan.");
    expect((await drift(["--canary", "--version", CANDIDATE])).err).toBe("--canary takes its windows and versions from the plan.");
    expect((await drift(["--since", "2026-01-02"])).err).toBe("Give --canary, or --since, --until, --reference-since and --reference-until.");
    const window = ["--since", "2026-01-02", "--until", "2026-01-03", "--reference-since", "2026-01-01", "--reference-until", "2026-01-02"];
    expect((await drift([...window, "--version", "nope"])).err).toBe("--version must be a version digest such as sha256:<64 hex>.");
    const signed = await drift([...window, "--version", BASELINE]);
    expect(signed.out).toContain("Traffic drift report (window): subject minus reference");
    expect(signed.out).toMatch(/Recorded as signed drift report 1 \([a-f0-9]{64}\)\./);
    const canary = await drift(["--canary", "--json"]);
    expect(JSON.parse(canary.out)).toMatchObject({ body: { mode: "canary", tripped: [] }, recorded: { sequence: 2 } });
    const shadow = await run(workspace, ["shadow", "status", "--agent", "other-agent", "--json"]);
    expect(JSON.parse(shadow.out)).toEqual({ agentId: "other-agent", shadow: null, runs: 0, tokens: 0, unfinished: false });
  });
});
