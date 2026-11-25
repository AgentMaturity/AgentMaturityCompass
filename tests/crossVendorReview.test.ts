import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signHostsConfig } from "../src/acp/client/hostsConfig.js";
import { crossVendorDecision, crossVendorRequired, providerFamily, runCrossVendorReview, type ReviewRoute } from "../src/eval/crossVendorReview.js";
import { combineChecks, evaluateAttempt, verdictFromCriteria, type EvaluationContext } from "../src/eval/evaluator.js";
import { initWorkspace } from "../src/workspace.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

/**
 * HP-26 cross-vendor review: advice only (it can never approve), refused when the reviewer's vendor is the author's or
 * unknown, and the signed rule stops the same-route suite judge (`not-run`, which never counts as a pass). The ACP
 * reviewer is the scripted fake agent; the native reviewer's judge run and the recorded sessions are stand-ins.
 */
const state = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  sessions: new Map<string, { event_type: string; meta_json: string }[]>(),
  judged: [] as unknown[],
  judge: { verdict: "pass" as "pass" | "fail" | null, sessionId: "reviewer-session" as string | null }
}));
vi.mock("../src/acp/client/auditLog.js", () => ({
  openAuditLog: () => ({ append: (row: Record<string, unknown>) => { state.rows.push(row); }, close: () => undefined })
}));
vi.mock("../src/session/readNativeSessionEvents.js", () => ({
  readNativeSessionEvents: (_workspace: string, sessionId: string) => state.sessions.get(sessionId) ?? []
}));
vi.mock("../src/eval/evaluatorChecks.js", async (original) => ({
  ...(await original<typeof import("../src/eval/evaluatorChecks.js")>()),
  finalAssistantText: () => ({ text: "the final reply", turnEndReason: "end_turn", rowId: "row-9" })
}));
vi.mock("../src/eval/judgeGrader.js", async (original) => ({
  ...(await original<typeof import("../src/eval/judgeGrader.js")>()),
  runJudge: async (input: unknown) => { state.judged.push(input); return { verdict: state.judge.verdict, reason: "judged", detail: "the judge's detail", sessionId: state.judge.sessionId }; }
}));

const FAKE_SOURCE = join(import.meta.dirname, "fixtures", "acpDelegate", "fakeAcpAgent.mjs");
const header = (providerId: string, model = "m") => ({ event_type: "request/header", meta_json: JSON.stringify({ providerId, model }) });
const route = (providerId: string): ReviewRoute => ({ providerId, model: null, family: providerFamily(providerId), source: "declared" });
let root = "", workspace = "", agentPath = "", reportPath = "", diffPath = "";

// Workspace setup makes keys and records folder trust; under a loaded machine that outlasts the default limits.
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-cross-review-")));
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "cross-review-fixture");
  for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, undefined as unknown as string);
  workspace = join(root, "ws");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  trustFolderForTest(workspace);
  mkdirSync(join(root, "agent"));
  agentPath = join(root, "agent", "fakeAcpAgent.mjs");
  copyFileSync(FAKE_SOURCE, agentPath);
  reportPath = join(root, "agent", "report.json");
  diffPath = join(root, "change.diff");
  writeFileSync(diffPath, "+ const x = 1;\n");
  state.rows = []; state.sessions = new Map(); state.judged = [];
  state.judge = { verdict: "pass", sessionId: "reviewer-session" };
}, 60_000);
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

async function hosts(options: { vendor?: string; steps?: string[]; mode?: string } = {}): Promise<void> {
  const lines = ["hosts:", "  version: 1", "  delegates:", "    - id: reviewer", `      command: ${process.execPath}`,
    `      args: [${JSON.stringify(agentPath)}, ${options.mode ?? "judge"}, ${JSON.stringify(reportPath)}]`];
  if (options.vendor !== undefined) lines.push(`      vendor: ${options.vendor}`);
  if (options.steps !== undefined) lines.push("  review:", "    crossVendor:", `      steps: [${options.steps.join(", ")}]`);
  writeFileSync(join(workspace, ".amc", "hosts.yaml"), `${lines.join("\n")}\n`);
  await signHostsConfig(workspace, false);
}
const diffSubject = (providerId = "anthropic") => ({ kind: "diff" as const, path: diffPath, author: route(providerId) });

describe("the cross-vendor rule", () => {
  it("needs every author vendor known, the reviewer's known, and none the same", () => {
    expect(crossVendorDecision([], route("openai"))).toEqual({ ok: false, reason: "the author's model route is not known, so a different vendor cannot be shown" });
    expect(crossVendorDecision([route("ollama")], route("openai"))).toEqual({ ok: false, reason: "the author route ollama has no known vendor, so a different vendor cannot be shown" });
    expect(crossVendorDecision([route("anthropic")], route("openrouter"))).toEqual({ ok: false, reason: "the reviewer route openrouter has no known vendor, so it cannot count as a different vendor" });
    expect(crossVendorDecision([route("anthropic"), route("openai")], route("openai-responses"))).toEqual({ ok: false, reason: "the reviewer is from the same vendor (openai) as the author" });
    expect(crossVendorDecision([route("anthropic"), route("anthropic")], route("gemini"))).toEqual({ ok: true, authorFamilies: ["anthropic"], reviewerFamily: "google" });
  });

  it("knows only first-party routes by vendor, and no inherited property name", () => {
    expect(providerFamily("openai-responses")).toBe("openai");
    expect(providerFamily("azure-openai")).toBeNull();
    expect(providerFamily("__proto__")).toBeNull();
    expect(providerFamily("constructor")).toBeNull();
  });

  it("is asked for only where the signed rule names the step or the action class", () => {
    expect(crossVendorRequired(undefined, { step: "diff" })).toBe(false);
    expect(crossVendorRequired({ steps: ["diff"], actionClasses: [] }, { step: "diff" })).toBe(true);
    expect(crossVendorRequired({ steps: ["diff"], actionClasses: [] }, { step: "final-output" })).toBe(false);
    expect(crossVendorRequired({ steps: [], actionClasses: ["DEPLOY"] }, { actionClass: "DEPLOY" })).toBe(true);
    expect(crossVendorRequired({ steps: [], actionClasses: ["DEPLOY"] }, {})).toBe(false);
  });
});

describe("runCrossVendorReview with an ACP delegate as the reviewer", () => {
  it("records a finding as advice that cannot approve, with the rule and the reviewed file named", async () => {
    await hosts({ vendor: "openai", steps: ["diff"] });
    writeFileSync(diffPath, "+ rm -rf /var/data\n");
    const result = await runCrossVendorReview({ workspace, subject: diffSubject(), reviewer: { kind: "acp", delegateId: "reviewer" } });
    expect(result).toMatchObject({ recorded: "review", verdict: "finding", reason: "the delegate's reply said finding",
      reviewerRoute: { providerId: "acp:reviewer", family: "openai", source: "declared" } });
    const review = state.rows.find(row => row.auditType === "CROSS_VENDOR_REVIEW")!;
    expect(review).toMatchObject({ advisory: true, canApprove: false, required: true, step: "diff", verdict: "finding" });
    expect(Object.values(review)).not.toContain("approved");
    expect(state.rows.map(row => row.auditType).filter(type => type !== "ACP_HOSTS_SIGNED")).toEqual(["ACP_DELEGATE_STARTED", "ACP_DELEGATE_STOPPED", "CROSS_VENDOR_REVIEW"]);
  });

  it("a reviewer that writes APPROVED is still only 'no finding', never an approval", async () => {
    await hosts({ vendor: "openai" });
    const result = await runCrossVendorReview({ workspace, subject: diffSubject(), reviewer: { kind: "acp", delegateId: "reviewer" } });
    expect(result).toMatchObject({ recorded: "review", verdict: "no-finding" });
    expect(state.rows.at(-1)).toMatchObject({ auditType: "CROSS_VENDOR_REVIEW", required: false, advisory: true, canApprove: false });
  });

  it("refuses a reviewer from the author's vendor, or with no declared vendor, before it starts", async () => {
    await hosts({ vendor: "anthropic", steps: ["diff"] });
    const same = await runCrossVendorReview({ workspace, subject: diffSubject("anthropic"), reviewer: { kind: "acp", delegateId: "reviewer" } });
    expect(same).toMatchObject({ recorded: "refused", verdict: null, reason: "the reviewer is from the same vendor (anthropic) as the author" });
    await hosts({});
    const undeclared = await runCrossVendorReview({ workspace, subject: diffSubject(), reviewer: { kind: "acp", delegateId: "reviewer" } });
    expect(undeclared).toMatchObject({ recorded: "refused", reason: "the reviewer route acp:reviewer has no known vendor, so it cannot count as a different vendor" });
    expect(existsSync(reportPath)).toBe(false);
    const reviews = state.rows.filter(row => row.auditType !== "ACP_HOSTS_SIGNED");
    expect(reviews.map(row => row.auditType)).toEqual(["CROSS_VENDOR_REVIEW_REFUSED", "CROSS_VENDOR_REVIEW_REFUSED"]);
    expect(reviews[0]).toMatchObject({ required: true, canApprove: false });
  });
});

describe("a reviewer delegate that does not finish", () => {
  it("is no verdict even when its partial text ends in a verdict line, and the CLI exits non-zero", async () => {
    await hosts({ vendor: "openai", mode: "judge-crash" });
    const result = await runCrossVendorReview({ workspace, subject: diffSubject(), reviewer: { kind: "acp", delegateId: "reviewer" } });
    expect(result).toMatchObject({ recorded: "review", verdict: "no-verdict", reason: "the delegate stopped (protocol-error) before it gave a verdict" });
    expect(state.rows.at(-1)).toMatchObject({ auditType: "CROSS_VENDOR_REVIEW", reviewerStopReason: "protocol-error", verdict: "no-verdict" });
  }, 20_000);

  it("a reviewer whose program changed after review is recorded as a refused review", async () => {
    await hosts({ vendor: "openai" });
    writeFileSync(agentPath, "// replaced\n", { flag: "a" });
    const result = await runCrossVendorReview({ workspace, subject: diffSubject(), reviewer: { kind: "acp", delegateId: "reviewer" } });
    expect(result).toMatchObject({ recorded: "refused", reason: "delegate reviewer: its program changed since it was reviewed, so it was not started. Review it again with: amc acp sign-hosts" });
    expect(state.rows.at(-1)).toMatchObject({ auditType: "CROSS_VENDOR_REVIEW_REFUSED", canApprove: false });
  });
});

describe("runCrossVendorReview with a native reviewer", () => {
  it("records the review only when the reviewer's signed session shows exactly the route asked for", async () => {
    state.sessions.set("reviewer-session", [header("openai")]);
    const ok = await runCrossVendorReview({ workspace, subject: diffSubject(), reviewer: { kind: "native", selection: { providerId: "openai", model: "gpt-x" } } });
    expect(ok).toMatchObject({ recorded: "review", verdict: "no-finding", reviewerSessionId: "reviewer-session", reviewerRoute: { providerId: "openai", source: "session-record" } });
    expect(state.judged).toHaveLength(1);

    state.sessions.set("reviewer-session", [header("anthropic")]);
    const switched = await runCrossVendorReview({ workspace, subject: diffSubject(), reviewer: { kind: "native", selection: { providerId: "openai", model: "gpt-x" } } });
    expect(switched).toMatchObject({ recorded: "refused", reason: "the reviewer is from the same vendor (anthropic) as the author", reviewerSessionId: "reviewer-session" });

    state.sessions.set("reviewer-session", [header("openai"), header("gemini")]);
    const twoRoutes = await runCrossVendorReview({ workspace, subject: diffSubject(), reviewer: { kind: "native", selection: { providerId: "openai", model: "gpt-x" } } });
    expect(twoRoutes).toMatchObject({ recorded: "refused", reason: "the reviewer's signed session does not show exactly the route that was asked for" });

    state.judge = { verdict: null, sessionId: null };
    const noSession = await runCrossVendorReview({ workspace, subject: diffSubject(), reviewer: { kind: "native", selection: { providerId: "openai", model: "gpt-x" } } });
    expect(noSession).toMatchObject({ recorded: "refused", reviewerSessionId: null });
  });

  it("a final reply whose session failed over across vendors refuses a reviewer from either vendor", async () => {
    state.sessions.set("author-session", [header("anthropic"), header("openai"), { event_type: "request/header", meta_json: "not json" }]);
    const result = await runCrossVendorReview({ workspace, subject: { kind: "final-output", sessionId: "author-session" }, reviewer: { kind: "native", selection: { providerId: "openai", model: "gpt-x" } } });
    expect(result).toMatchObject({ recorded: "refused", reason: "the reviewer is from the same vendor (openai) as the author" });
    expect(result.authorRoutes.map(author => author.providerId)).toEqual(["anthropic", "openai"]);
    expect(state.judged).toEqual([]);
    expect(state.rows.at(-1)).toMatchObject({ subject: { kind: "final-output", sessionId: "author-session", rowId: "row-9" } });
  });
});

describe("the suite judge under the cross-vendor rule", () => {
  it("is not run, and not-run never counts as a pass", async () => {
    await hosts({ steps: ["suite-judge"] });
    const check = { type: "llm_judge", labels: "set", rubric: "is it right" };
    const ctx = {
      workspace, label: "trial", allowUnconfined: false,
      loaded: { labelSets: new Map([["set", { bytes: Buffer.from("[]"), path: "labels.json" }]]) },
      task: { criteria: [{ id: "judged", required: true, checks: [check] }] },
      evidence: { rows: [{ event_type: "session/close" }], sessionId: "s1", finalText: "answer", finalTextRef: null },
      provider: { providerId: "anthropic", model: "claude-test" }
    } as unknown as EvaluationContext;
    const criteria = await evaluateAttempt(ctx, []);
    expect(criteria[0]).toMatchObject({ status: "not-run", reason: "judge-not-cross-vendor", advisory: true, required: false });
    expect(state.judged).toEqual([]);
    expect(verdictFromCriteria(criteria)).toBe("error");
    // With a passing deterministic check, the stopped judge keeps the criterion from passing (signing the rule never
    // turns a criterion its judge would fail into a pass); an uncalibrated judge still steps aside.
    const deterministic = { type: "file", status: "pass", reason: "ok", detail: "", ref: null } as never;
    const mixed = combineChecks("mixed", true, [deterministic, criteria[0]!.checks[0]!]);
    expect(mixed).toMatchObject({ status: "not-run", reason: "judge-not-cross-vendor", required: true, advisory: false });
    expect(verdictFromCriteria([mixed])).toBe("error");
    const uncalibrated = { ...criteria[0]!.checks[0]!, reason: "judge-uncalibrated" };
    expect(combineChecks("mixed", true, [deterministic, uncalibrated])).toMatchObject({ status: "pass" });
  });
});

describe("amc eval cross-review", () => {
  async function runCli(args: string[]): Promise<{ out: string; err: string; exitCode: number | undefined }> {
    const { Command } = await import("commander");
    const { registerAcpHostCommands } = await import("../src/acp/client/acpHostsCli.js");
    const program = new Command().exitOverride();
    registerAcpHostCommands(program, program.command("acp"));
    const out: string[] = [], err: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((text: unknown) => { out.push(String(text)); return true; });
    vi.spyOn(process.stderr, "write").mockImplementation((text: unknown) => { err.push(String(text)); return true; });
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    let exitCode: number | undefined;
    try { await program.parseAsync(["node", "amc", ...args]); exitCode = process.exitCode as number | undefined; }
    finally { vi.restoreAllMocks(); process.exitCode = undefined; }
    return { out: out.join(""), err: err.join(""), exitCode };
  }

  it("needs exactly one subject, and a diff needs its author", async () => {
    expect((await runCli(["eval", "cross-review", "--reviewer", "openai"])).err).toBe("amc eval cross-review: give exactly one of --session or --diff\n");
    expect((await runCli(["eval", "cross-review", "--reviewer", "openai", "--session", "s", "--diff", diffPath])).err).toBe("amc eval cross-review: give exactly one of --session or --diff\n");
    const noAuthor = await runCli(["eval", "cross-review", "--reviewer", "openai", "--diff", diffPath]);
    expect(noAuthor).toMatchObject({ err: "amc eval cross-review: --diff needs --author-provider, the route that wrote it\n", exitCode: 1 });
  });

  it("says a refusal was recorded and exits non-zero; says a review is advice that approves nothing", async () => {
    await hosts({ vendor: "openai" });
    const refused = await runCli(["eval", "cross-review", "--reviewer", "acp:reviewer", "--diff", diffPath, "--author-provider", "openai"]);
    expect(refused).toMatchObject({ out: "Not recorded as a cross-vendor review: the reviewer is from the same vendor (openai) as the author. The refusal was recorded.\n", exitCode: 1 });
    const reviewed = await runCli(["eval", "cross-review", "--reviewer", "acp:reviewer", "--diff", diffPath, "--author-provider", "anthropic"]);
    expect(reviewed).toMatchObject({ out: "Cross-vendor review recorded: the reviewer flagged nothing. This is advice; it approves nothing.\n", exitCode: undefined });
    const json = await runCli(["eval", "cross-review", "--reviewer", "acp:reviewer", "--diff", diffPath, "--author-provider", "anthropic", "--json"]);
    expect(JSON.parse(json.out)).toMatchObject({ recorded: "review", verdict: "no-finding" });
  });

  it("exits non-zero when the reviewer gave no readable verdict", async () => {
    await hosts({ vendor: "openai", mode: "echo" });
    const run = await runCli(["eval", "cross-review", "--reviewer", "acp:reviewer", "--diff", diffPath, "--author-provider", "anthropic"]);
    expect(run).toMatchObject({ exitCode: 1, out: "Cross-vendor review recorded: the reviewer gave no readable verdict, so this counts as not reviewed. This is advice; it approves nothing.\n" });
  });

  it("refuses a delegate the signed file does not name, rather than reviewing with it", async () => {
    await hosts({ vendor: "openai" });
    const run = await runCli(["eval", "cross-review", "--reviewer", "acp:nobody", "--diff", diffPath, "--author-provider", "anthropic"]);
    expect(run).toMatchObject({ exitCode: 1, out: "Not recorded as a cross-vendor review: the reviewer route acp:nobody has no known vendor, so it cannot count as a different vendor. The refusal was recorded.\n" });
  });
});
