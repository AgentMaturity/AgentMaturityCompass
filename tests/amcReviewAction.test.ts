import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A pull request gets a review on GitHub. One job reads and holds the key, the other one writes and never sees it. */
interface Step { readonly name?: string; readonly id?: string; readonly if?: string; readonly uses?: string; readonly run?: string; readonly env?: Record<string, string>; readonly with?: Record<string, string> }
interface Action { readonly inputs: Record<string, unknown>; readonly runs: { readonly steps: readonly Step[] } }
interface Job { readonly permissions: Record<string, string>; readonly if?: string; readonly steps: readonly Step[] }
const read = (file: string): string => readFileSync(join("amc-action/review", file), "utf8");
const reads = YAML.parse(read("action.yml")) as Action, writes = YAML.parse(read("comment/action.yml")) as Action;
const flow = YAML.parse(read("workflow.yml")) as { readonly on: Record<string, unknown>; readonly permissions: object; readonly jobs: Record<"review" | "comment", Job> };

describe("the ready workflow and its two parts", () => {
  it("gives the key and the right to write to two different jobs", () => {
    expect(Object.keys(flow.on)).toEqual(["pull_request"]);
    expect(flow.permissions).toEqual({});
    expect(flow.jobs.review.permissions).toEqual({ contents: "read" });
    expect(flow.jobs.comment.permissions).toEqual({ "pull-requests": "write" });
    expect(JSON.stringify(flow.jobs.review)).toContain("secrets.");
    expect(JSON.stringify(flow.jobs.comment)).not.toMatch(/secrets\.|PROVIDER_KEY/);
    expect(JSON.stringify(writes)).not.toMatch(/PROVIDER_KEY/);
    expect(flow.jobs.comment.if).toBe("needs.review.outputs.sha256 != ''");
  });

  it("never checks out the pull request, pins every foreign step, and keeps expressions out of what runs", () => {
    for (const [action, base] of [[reads, ""], [writes, ""]] as const) {
      const used = [...JSON.stringify(action).matchAll(/\binputs\.([\w-]+)/g)].map(match => match[1]!);
      for (const input of used) expect(action.inputs, input + base).toHaveProperty(input);
      for (const step of action.runs.steps) {
        if (step.uses !== undefined) expect(step.uses).toMatch(/^[\w.-]+\/[\w./-]+@[a-f0-9]{40}$/);
        expect(step.uses ?? "").not.toContain("actions/checkout");
        expect(`${step.run ?? ""}${step.with?.script ?? ""}`, step.name).not.toMatch(/\$\{\{|git (clone|fetch|checkout)|gh pr checkout/);
      }
    }
    expect([...flow.jobs.review.steps, ...flow.jobs.comment.steps].map(step => step.uses)).toEqual(["AgentMaturity/AgentMaturityCompass/amc-action/review@<reviewed-commit-sha>", "AgentMaturity/AgentMaturityCompass/amc-action/review/comment@<reviewed-commit-sha>"]);
  });

  it("shows the key only to the step that asks the AI", () => {
    for (const step of reads.runs.steps.filter(one => one.id !== "review")) expect(step.env?.AMC_CI_PROVIDER_KEY, step.name).toBe("");
  });

  it("stands word for word in the guide", () => { expect(readFileSync("docs/GITHUB_REVIEW.md", "utf8")).toContain(read("workflow.yml").trimEnd()); });

  it("leaves a pull request from a copy of the project alone, and says why", () => {
    const step = reads.runs.steps[0]!, folder = mkdtempSync(join(tmpdir(), "amc-origin-"));
    const start = (env: Record<string, string>) => {
      const out = join(folder, "out"), summary = join(folder, "summary"); writeFileSync(out, ""); writeFileSync(summary, "");
      const done = spawnSync("bash", ["-c", step.run!], { encoding: "utf8", env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: summary, GITHUB_REPOSITORY: "team/project", GITHUB_EVENT_NAME: "pull_request", ...env } });
      return { code: done.status, said: done.stdout, own: readFileSync(out, "utf8") };
    };
    try {
      expect(start({ HEAD_REPOSITORY: "team/project" })).toEqual({ code: 0, said: "", own: "own=true\n" });
      const other = start({ HEAD_REPOSITORY: "stranger/project" });
      expect(other).toMatchObject({ code: 0, own: "" });
      expect(other.said).toContain("AMC did not review this change. It comes from a copy of the project, and GitHub gives no keys to those.");
      expect(start({ HEAD_REPOSITORY: "team/project", GITHUB_EVENT_NAME: "pull_request_target" }).code).toBe(1);
      for (const later of reads.runs.steps.slice(1, -1)) expect(later.if, later.name).toContain("steps.origin.outputs.own == 'true'");
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
});

const REMARK = { file: "src/a.ts", line: 4, side: "new", severity: "high", quote: "rm(all)", description: "It deletes too much." };
const SAID = { ai: "ollama/small", advice: "This is advice; it approves nothing.", remarks: [REMARK], reviewed: ["src/a.ts"], notReviewed: [], leftOut: [".env"], noLines: [], unknownToGit: [], unsure: [], droppedRemarks: 0, parts: [{ record: "r-1", sha256: "x", files: ["src/a.ts"], verdict: "finding" }], exitCode: 0 };
const COMMIT = "c".repeat(40);

describe("the job that asks", () => {
  let folder = "";
  beforeEach(() => { folder = realpathSync(mkdtempSync(join(tmpdir(), "amc-ask-job-"))); });
  afterEach(() => { rmSync(folder, { recursive: true, force: true }); });
  /** A program in the place of AMC. It notes how it was started. */
  const start = (review: string, env: Record<string, string> = {}) => {
    const cli = join(folder, "cli.mjs"), calls = join(folder, "calls"), output = join(folder, "output"), summary = join(folder, "summary");
    writeFileSync(cli, `import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
      const args = process.argv.slice(2); appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, cwd: process.cwd(), home: process.env.HOME, names: Object.keys(process.env) }) + "\\n");
      if (args[0] === "init") { mkdirSync(".amc/keys", { recursive: true }); writeFileSync(".amc/keys/monitor_ed25519.pub", "public"); }
      if (args[0] === "review") { process.stdout.write(${JSON.stringify(review)}.replaceAll("PASSPHRASE", process.env.AMC_VAULT_PASSPHRASE)); process.exitCode = 1; }
      if (args[1] === "export") writeFileSync(args.at(-1), "sealed");`);
    writeFileSync(output, ""); writeFileSync(summary, "");
    const done = spawnSync(process.execPath, [resolve("amc-action/review/run-review.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: folder, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
      GITHUB_TOKEN: "ghs_secret", AMC_CI_CLI: cli, AMC_CI_CHANGE: join(folder, "change.diff"), AMC_CI_COMMIT: COMMIT, AMC_CI_AI: "ollama/small", AMC_CI_PROVIDER_KEY: "sk-made-up", ...env } });
    const out = Object.fromEntries(readFileSync(output, "utf8").split("\n").filter(Boolean).map(line => line.split("=", 2) as [string, string]));
    return { code: done.status, log: done.stdout + done.stderr, out, calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").map(line => JSON.parse(line) as { args: string[]; cwd: string; home: string; names: string[] }) : [] };
  };

  it("keeps the review and each signed record, and hands the program no token of GitHub", () => {
    const { code, out, calls } = start(JSON.stringify(SAID));
    expect(code).toBe(0);
    const bytes = readFileSync(join(out.folder!, "review.json"));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(out.sha256);
    expect(JSON.parse(bytes.toString("utf8"))).toMatchObject({ version: 1, commit: COMMIT, ai: "ollama/small", remarks: [REMARK], leftOut: [".env"], problem: null, records: ["part-1.json"] });
    expect(calls.map(call => call.args.slice(0, 2).join(" "))).toEqual(["init --minimal", "review --diff", "session export", "session verify-export"]);
    expect(calls[1]!.args).toEqual(["review", "--diff", join(folder, "change.diff"), "--ai", "ollama/small", "--json", "--credential", "AMC_CI_PROVIDER_KEY"]);
    expect(calls.every(call => !call.names.includes("GITHUB_TOKEN") && call.home.startsWith(folder) && !existsSync(call.cwd))).toBe(true);
    expect(calls.some(call => call.args.includes("--include-content"))).toBe(false);
    expect(start(JSON.stringify(SAID), { AMC_CI_INCLUDE_CONTENT: "true" }).calls.at(-1)!.args).toContain("--include-content");
  });

  it("turns red with the sentence of AMC, and with nothing when a file holds the key", () => {
    const refused = start(JSON.stringify({ remarks: null, refusal: "This change is too long\n::set-output name=x::y" }));
    expect(refused).toMatchObject({ code: 1, out: {} });
    expect(refused.log).toBe("::error::AMC did not review this change. This change is too long ::set-output name=x::y\n");
    expect(start("words").log).toContain("AMC ended without a review.");
    // No answer at all: nobody gets a comment about a review that did not happen.
    const none = { ...SAID, remarks: [], reviewed: [], notReviewed: ["src/a.ts"] };
    expect(start(JSON.stringify({ ...none, problem: "The AI took too long." }))).toMatchObject({ code: 1, out: {}, log: "::error::AMC did not review this change. The AI took too long.\n" });
    expect(start(JSON.stringify(none))).toMatchObject({ code: 1, out: {} });
    const key = start(JSON.stringify({ ...none, problem: "The AI company did not accept your key. Save a new one at a terminal: amc credentials set" }));
    expect(key.log).toContain("Put the key into your project on GitHub");
    expect(key.log).not.toContain("amc credentials set");
    expect(start(JSON.stringify({ ...none, reviewed: ["b.ts"], problem: "The AI took too long." })).code).toBe(0);
    expect(start(JSON.stringify({ ...none, notReviewed: [], leftOut: [".env"] })).code).toBe(0);
    for (const secret of ["sk-made-up", "PASSPHRASE"]) {
      const leaky = start(JSON.stringify({ ...SAID, remarks: [{ ...REMARK, quote: secret }] }));
      expect(leaky).toMatchObject({ code: 1, out: {} });
      expect(leaky.log).not.toContain("sk-made-up");
    }
    expect(start("", { AMC_CI_AI: "--help" }).calls.length).toBe(calls().length);
    function calls(): string[] { return readFileSync(join(folder, "calls"), "utf8").trim().split("\n"); }
  });
});

describe("the job that writes", () => {
  const { postReview } = createRequire(import.meta.url)("../amc-action/review/post-review.cjs") as { postReview: (input: unknown) => Promise<void> };
  const REVIEW = { version: 1, commit: COMMIT, monitor: "a".repeat(64), ai: "ollama/small", remarks: [REMARK], reviewed: ["src/a.ts"], notReviewed: [], unsure: [], leftOut: [], noLines: [], droppedRemarks: 0, problem: null, records: ["part-1.json"] };
  let folder = "";
  beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "amc-post-")); });
  afterEach(() => { rmSync(folder, { recursive: true, force: true }); });
  const post = async (review: unknown, createReview = vi.fn(async (_review: Record<string, unknown>) => undefined), change = "") => {
    const file = join(folder, "review.json"), body = JSON.stringify(review);
    writeFileSync(file, body + change);
    await postReview({ github: { rest: { pulls: { createReview } } }, context: { repo: { owner: "team", repo: "project" }, payload: { pull_request: { number: 7, head: { sha: COMMIT } } } }, file, sha256: createHash("sha256").update(body).digest("hex") });
    return createReview.mock.calls.map(call => call[0] as { event: string; body: string; commit_id: string; comments: Record<string, unknown>[] });
  };

  it("writes one review of the kind comment, each remark on its line", async () => {
    const sent = await post({ ...REVIEW, remarks: [REMARK, { ...REMARK, side: "old", line: 2 }, { ...REMARK, file: "b.ts", line: null, description: "No line." }], notReviewed: ["c.ts"], problem: "The AI took too long." });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ event: "COMMENT", commit_id: COMMIT, comments: [{ path: "src/a.ts", line: 4, side: "RIGHT" }, { path: "src/a.ts", line: 2, side: "LEFT" }] });
    expect(sent[0]!.body).toContain("It is advice; it approves nothing.");
    expect(sent[0]!.body).toContain("It does not show that the remarks are right.");
    expect(sent[0]!.body).toMatch(/Not reviewed: c&#46;ts\. The AI took too long&#46;/);
    expect(sent[0]!.body).toContain("b&#46;ts\n\n**high** No line&#46;");
  });

  it("does not call a file good about which the AI could not tell", async () => {
    const [none] = await post({ ...REVIEW, remarks: [], unsure: ["src/a.ts"] });
    expect(none!.body).not.toContain("nothing to repair");
    expect(none!.body).toContain("The AI could not tell about src&#47;a&#46;ts.");
    expect((await post({ ...REVIEW, remarks: [], reviewed: ["src/a.ts", "b.ts"], unsure: ["b.ts"] }))[0]!.body).toContain("The AI found nothing to repair in 1 file.");
  });

  it("writes words of the AI as text: nobody is called, and nothing becomes a link, a picture or HTML", async () => {
    const [sent] = await post({ ...REVIEW, remarks: [{ ...REMARK, description: "@team/owners <img src=x> [a](http://b)\n/approve", quote: "`@x`" }] });
    expect(sent!.comments[0]!.body).not.toMatch(/[@<[`]|\n\/approve/);
  });

  it("puts all remarks into the text when GitHub cannot place one, and passes every other error on", async () => {
    const once = vi.fn(async (_review: Record<string, unknown>) => undefined).mockRejectedValueOnce(Object.assign(new Error("no such line"), { status: 422 }));
    const sent = await post(REVIEW, once);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ event: "COMMENT", comments: [] });
    expect(sent[1]!.body).toContain("src&#47;a&#46;ts, line 4");
    await expect(post(REVIEW, vi.fn(async () => { throw Object.assign(new Error("no right"), { status: 403 }); }))).rejects.toThrow("no right");
    const many = vi.fn(async (_review: Record<string, unknown>) => undefined).mockRejectedValueOnce(Object.assign(new Error("no such line"), { status: 422 }));
    const long = (await post({ ...REVIEW, remarks: Array.from({ length: 96 }, () => ({ ...REMARK, description: ".".repeat(500) })) }, many))[1]!.body;
    expect(long.length).toBeLessThan(65_536);
    expect(long).toMatch(/\d+ more remarks stand in review\.json\./);
  });

  it("writes nothing when the review was changed, belongs to another commit, or has another shape", async () => {
    const none = vi.fn(async (_review: Record<string, unknown>) => undefined);
    await expect(post(REVIEW, none, " ")).rejects.toThrow("This review cannot be read, so AMC wrote no comment.");
    await expect(post({ ...REVIEW, commit: "d".repeat(40) }, none)).rejects.toThrow("another commit");
    for (const wrong of [{ version: 2 }, { remarks: [{ ...REMARK, event: "APPROVE" }] }, { remarks: [{ ...REMARK, line: "4" }] }, { remarks: Array.from({ length: 201 }, () => REMARK) }, { records: ["../x"] }, { reviewed: "all" }, { monitor: "`x`" }]) {
      await expect(post({ ...REVIEW, ...wrong }, none), JSON.stringify(wrong).slice(0, 60)).rejects.toThrow("cannot be read");
    }
    expect(none).not.toHaveBeenCalled();
  });
});
