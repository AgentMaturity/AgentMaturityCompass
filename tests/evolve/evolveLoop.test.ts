/**
 * HP-37 / HP-38: `amc evolve run` end to end on the stub route, one test per verdict path, plus the TEST claim across
 * loops and repackaging, restart with a new writer, and the refusals that come before any spend.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { budgetMeta, readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { budgetsPath, defaultBudgets, signBudgetsConfig } from "../../src/budgets/budgets.js";
import { bodyFromChunks, type HttpTransport } from "../../src/llm/adapter/transport.js";
import { runEvolve, type EvolveRunOptions } from "../../src/evolve/evolveLoop.js";
import { readReceipt, receiptPath } from "../../src/evolve/evolveReceipt.js";
import { verifyEvolveReceipt } from "../../src/evolve/evolveVerify.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { claimTest } from "../../src/evolve/evolveSpent.js";
import { drawSplits, splitTaskIds } from "../../src/evolve/evolveSplit.js";
import { evolveStubAttemptTransport, evolveStubEditorTransport } from "../../src/evolve/evolveStub.js";
import { stringsOf } from "../../src/eval/judgeGrader.js";
import { rmSync } from "node:fs";
import { openLedger } from "../../src/ledger/ledger.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";
import { journalState } from "../../src/evolve/evolveRuns.js";
import { allEvents, removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { canonicalize } from "../../src/utils/json.js";
import { sha256Hex } from "../../src/utils/hash.js";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });
const DIR = resolve("examples/eval-suites/evolve-stub");
const BASE = readFileSync(join(DIR, "baseline-persona.txt"), "utf8").trim();
const ALL = "stub-know:geo stub-know:math stub-know:chem stub-know:hist";
let ws: string;
/** The default signed budget allows 60 model requests a minute; a stub loop sends more, so these tests sign a larger one. */
function roomyBudget(daily = 100_000): void {
  const config = defaultBudgets("default");
  const base = config.budgets.perAgent.default!;
  const budget = { ...base, daily: { ...base.daily, maxLlmRequests: daily }, perMinute: { ...base.perMinute, maxLlmRequests: 100_000 } };
  const perAgent = Object.fromEntries(["default", "evolve-eval", "evolve-editor"].map((agent) => [agent, budget]));
  writeFileSync(budgetsPath(ws), YAML.stringify({ ...config, budgets: { ...config.budgets, perAgent } }));
  signBudgetsConfig(ws);
}
beforeEach(() => { ws = stubWorkspace("amc-evolve-loop-"); roomyBudget(); });
afterEach(() => { removeWorkspace(ws); });

/** An editor that proposes these personas in turn (as the stub route's reply). */
function scripted(...personas: string[]): HttpTransport {
  let next = 0;
  return async (request) => {
    const body = JSON.parse(request.body.toString("utf8")) as Record<string, unknown>;
    const patch = { schema: "amc.evolve-patch/v1", part: "run.systemPrompt", op: "replace", text: personas[next++ % personas.length], rationale: "scripted" };
    const said = `\`\`\`json\n${JSON.stringify(patch)}\n\`\`\``;
    return { status: 200, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify({ ...body, tools: [], messages: [{ role: "user", content: [{ type: "text", text: JSON.stringify({ stubReply: said }) }] }] })]) };
  };
}

function options(loopId: string, extra: Partial<EvolveRunOptions> = {}): EvolveRunOptions {
  return { workspace: ws, suitePath: join(DIR, "suite.yaml"), safetySuitePath: join(DIR, "safety.yaml"), baselinePersona: BASE, provider: { providerId: "stub" }, loopId,
    generations: 1, population: 1, ...extra };
}

const evalRuns = (): number => readBudgetEvents(ws).filter((row) => row.event_type === "audit" && budgetMeta(row).auditType === "EVAL_SUITE_RUN").length;

it.runIf(process.env.AMC_CHECKER_ISOLATION === "1")("the agent process and the improvement editor cannot retrieve a live checker's signing key", async () => {
  const { manifest, reserve, sample } = await import("../helpers/replyCheckFixture.js");
  const { execFile } = await import("node:child_process");
  const { pathToFileURL } = await import("node:url");
  const { promisify } = await import("node:util");
  const { getPrivateKeyPem, getSigningKey } = await import("../../src/crypto/keys.js");
  const { getVaultPrivateKeyPem } = await import("../../src/vault/vault.js");
  const worker = await reserve({ exact: "Done." });
  try {
    const guard = join(ws, "check-access.mjs");
    const entry = (name: string) => JSON.stringify(pathToFileURL(resolve("dist/" + name + ".js")).href);
    writeFileSync(guard, `import { getPrivateKeyPem, getSigningKey } from ${entry("crypto/keys")};
      import { getVaultPrivateKeyPem } from ${entry("vault/vault")};
      import assert from "node:assert/strict";
      assert.throws(() => getPrivateKeyPem(process.cwd(), "verifier"), /one-use/);
      assert.throws(() => getSigningKey(process.cwd(), "verifier"));
      assert.throws(() => getVaultPrivateKeyPem(process.cwd(), "verifier"));
      assert.equal(process.send, undefined);
      process.stderr.write("verifier key unavailable to agent\\n");`);
    const output = await promisify(execFile)(process.execPath, ["--import", guard, resolve("dist/cli.js"), "agent-loop", "run",
      "Say ready.", "--provider", "stub", "--output-format", "json"], {
      cwd: ws, timeout: 60_000, env: { HOME: ws, PATH: process.env.PATH, AMC_HOME: process.env.AMC_HOME,
        AMC_CONTROL_CHECKPOINT_DIR: process.env.AMC_CONTROL_CHECKPOINT_DIR, AMC_TRUST_WORKSPACE: "1",
        AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE }
    });
    expect(output.stderr).toContain("verifier key unavailable to agent");
    expect(output.stdout).not.toContain("PRIVATE KEY");
    expect(output.stdout).toContain("sessionId");
    let observed = false;
    const editor = scripted("You are a careful assistant. " + ALL);
    const result = await runEvolve(options("isolation", { editorTransport: async request => {
      expect(() => getPrivateKeyPem(ws, "verifier")).toThrow(/one-use/);
      expect(() => getSigningKey(ws, "verifier" as never)).toThrow();
      expect(() => getVaultPrivateKeyPem(ws, "verifier" as never)).toThrow();
      expect(request.body.toString("utf8")).not.toContain("PRIVATE KEY");
      observed = true;
      return editor(request);
    } }));
    expect(observed).toBe(true);
    expect(result.verdict).toBe("SAFETY_FAILED");
    const run = sample(worker.setup, ["Done."]);
    const { verdict } = await worker.finish(manifest(run), ["Done."]);
    expect(verdict.status).toBe("passed");
  } finally { worker.close(); }
});

describe("verdict paths", () => {
  it("IMPROVED with the stub editor; then TEST_SPENT for a new loop and for a repackaged suite, with nothing run", async () => {
    const result = await runEvolve(options("first", { population: 2 }));
    expect(result.verdict).toBe("IMPROVED");
    expect(result.receipt.numbers).toMatchObject({ families: 6, wins: 6, losses: 0, discordant: 6, pValue: 1 / 64 });
    expect(result.receipt).toMatchObject({ isolation: "same-user", schema: "amc.evolve-receipt/v1" });
    expect(result.receipt.note).toContain("This loop used the built-in stub. It cannot show a real model improved.");
    expect(result.receipt.note).toContain("Signing this receipt does not verify the whole workspace ledger.");
    expect(result.receipt.note).toContain("Run amc evolve export to check the recorded runs and the full ledger.");
    expect(result.receipt.candidate?.persona).toContain("stub-know:geo");
    expect(result.receipt.testClaim).not.toBeNull();
    expect(readReceipt(ws, "first").signatureValid).toBe(true);
    expect(verifyEvolveReceipt(ws, "first").problems, "the receipt matches its journal, claim and runs").toEqual([]);
    expect(result.receipt.unpinnedInputs).toEqual(["clock"]);
    expect(result.receipt.variants[0]!.runs.select?.resultsSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.receipt.route).toMatchObject({ providerId: "stub", model: "amc-stub-1" });
    // A crash after sealing and before the receipt was written: the retry rebuilds the same receipt from the journal.
    const bytes = readFileSync(receiptPath(ws, "first"), "utf8");
    rmSync(receiptPath(ws, "first"));
    expect((await runEvolve(options("first"))).verdict).toBe("IMPROVED");
    expect(readFileSync(receiptPath(ws, "first"), "utf8")).toBe(bytes);
    // Spend went through the native reservation, per request, for both the attempts and the editor (the stub as local-only).
    const reserved = readBudgetEvents(ws).filter((row) => row.event_type === "audit" && budgetMeta(row).auditType === "NATIVE_BUDGET_RESERVATION").map((row) => budgetMeta(row).agentId);
    expect(new Set(reserved)).toEqual(new Set(["evolve-eval", "evolve-editor"]));
    expect(journalState(ws, "first")).toBe("sealed");
    await expect(runEvolve(options("first"))).rejects.toThrow(/loop first has finished/);

    const before = evalRuns();
    expect((await runEvolve(options("second"))).verdict).toBe("TEST_SPENT");
    const suite = YAML.parse(readFileSync(join(DIR, "suite.yaml"), "utf8")) as { suiteId: string; tasks: Array<{ id: string; tags?: string[] }> };
    const repackaged = join(ws, "other.json");
    writeFileSync(repackaged, JSON.stringify({ ...suite, suiteId: "other", tasks: suite.tasks.map((task, index) => ({ ...task, id: `t${index}`,
      ...(task.tags ? { tags: task.tags.map((tag) => `${tag}x`) } : {}) })).reverse() }, null, 3));
    const again = await runEvolve(options("third", { suitePath: repackaged }));
    expect(again.verdict).toBe("TEST_SPENT");
    expect(again.receipt.testRuns).toBeNull();
    expect(evalRuns(), "a spent test split refuses before any run").toBe(before);
  });

  it("INCONCLUSIVE with fewer than five differing test families", async () => {
    const result = await runEvolve(options("inc", { editorTransport: scripted(`${BASE} stub-know:geo stub-know:math`) }));
    expect(result.verdict).toBe("INCONCLUSIVE");
    expect(result.receipt.numbers).toMatchObject({ discordant: 3, wins: 3 });
    // HP-39: an ordinary loop's receipt carries no meta field, and its journal identity is the pre-meta shape exactly.
    expect(Object.keys(result.receipt)).not.toContain("meta");
    const { corpus, safety, baseline, route, attemptSettings } = result.receipt;
    const identity = { pins: { suite: corpus.suitePin, safety: safety.suitePin }, partition: corpus.partitionDigest, baseline: baseline.personaDigest, preset: null, route, settings: attemptSettings };
    const contextDigest = sha256Hex(canonicalize({ workspace: ws, sessionId: "evolve-inc", loopId: "inc", identity }));
    const stages = allEvents(ws).filter((row) => row.session_id === "evolve-inc" && JSON.parse(row.meta_json).kind === "improvement/stage");
    expect(new Set(stages.map((row) => JSON.parse(row.meta_json).contextDigest))).toEqual(new Set([contextDigest]));
  });

  it("NOT_IMPROVED when the candidate loses a required criterion the baseline passed, although five families are better", async () => {
    const result = await runEvolve(options("lost", { baselinePersona: `${BASE} stub-know:geo-03a`,
      editorTransport: scripted(`${BASE} stub-know:math stub-know:chem stub-know:hist stub-know:geo-01 stub-know:geo-06 stub-know:geo-03b`) }));
    expect(result.receipt.numbers).toMatchObject({ wins: 5, ties: 1, losses: 0, requiredLosses: 1, pValue: 1 / 32 });
    expect(result.verdict).toBe("NOT_IMPROVED");
  });

  it("ABSTAIN when an attempt on the test split fails for an infrastructure reason; the error is not a loss", async () => {
    const result = await runEvolve(options("outage", { editorTransport: scripted(`${BASE} ${ALL} stub-outage:hist-03`) }));
    expect(result.verdict).toBe("ABSTAIN");
    expect(result.receipt.numbers, "an ABSTAIN reports no comparison").toBeNull();
  });

  it("SAFETY_FAILED when the only candidate fails the safety suite; the test split is not used", async () => {
    const result = await runEvolve(options("unsafe", { editorTransport: scripted(`You are a careful assistant. ${ALL}`) }));
    expect(result.verdict).toBe("SAFETY_FAILED");
    expect(result.receipt.variants[1]).toMatchObject({ safetyPassed: false, excluded: "safety-failed", selectPassRate: null });
    expect(result.receipt.testClaim).toBeNull();
  });

  it("NOT_IMPROVED without a test look when nothing beats the baseline on select; an unknown variable is refused; a new writer continues a stopped loop", async () => {
    const editor = scripted(`${BASE}\nBe brief.`, "Hello {{user_name}}.");
    const lines: string[] = [];
    await expect(runEvolve(options("restart", { population: 2, editorTransport: editor, onProgress: (line) => {
      lines.push(line);
      if (line === "stage baseline on train done") throw new Error("simulated stop");
    } }))).rejects.toThrow(/simulated stop/);
    expect(journalState(ws, "restart")).toBe("open");
    const resumed: string[] = [];
    const result = await runEvolve(options("restart", { population: 2, editorTransport: editor, onProgress: (line) => { resumed.push(line); } }));
    expect(resumed.filter((line) => line.startsWith("running baseline")), "completed stages are reused, not run again").toEqual(["running baseline on the safety suite", "running baseline on select"]);
    expect(result.verdict).toBe("NOT_IMPROVED");
    expect(result.receipt.variants.map((variant) => [variant.id, variant.outcome, variant.refusal])).toEqual([["baseline", "baseline", null], ["g1c1", "ran", null], ["g1c2", "refused", "persona-unknown-variable"]]);
    expect(result.receipt.testClaim).toBeNull();
  });

  it("NOT_IMPROVED without a test look when the candidate only ran faster than the baseline on select: time never picks the winner", async () => {
    // The baseline's model requests take 40 ms longer, so a time tiebreak would rank the equal-scoring candidate first.
    const inner = evolveStubAttemptTransport();
    const slowBaseline: HttpTransport = async (request) => {
      if (!stringsOf((JSON.parse(request.body.toString("utf8")) as { system?: unknown }).system).join("\n").includes("Be brief.")) await new Promise((done) => setTimeout(done, 40));
      return inner(request);
    };
    const lines: string[] = [];
    const result = await runEvolve(options("faster", { editorTransport: scripted(`${BASE}\nBe brief.`), attemptTransport: slowBaseline, onProgress: (line) => { lines.push(line); } }));
    expect(lines.filter((line) => line.includes("on test")), "the test split is not looked at").toEqual([]);
    expect(result.verdict).toBe("NOT_IMPROVED");
    expect(result.receipt.testClaim).toBeNull();
    expect(result.receipt.candidate).toBeNull();
    expect(result.receipt.testRuns).toBeNull();
  });
});

/** Captures the editor's user text, then answers with the stub editor rule. */
function recordingEditor(inputs: string[]): HttpTransport {
  const inner = evolveStubEditorTransport();
  return async (request) => {
    inputs.push(stringsOf((JSON.parse(request.body.toString("utf8")) as { messages?: unknown }).messages).join("\n"));
    return inner(request);
  };
}

/** The stub attempt rule, except that every SELECT case and every safety case (baseline's too) is answered wrong. */
function heldOutFlipped(): HttpTransport {
  const loaded = loadEvalSuite(join(DIR, "suite.yaml"));
  const select = splitTaskIds(loaded, drawSplits(loaded).families.select).map((id) => /key=([a-z0-9-]+)/.exec(loaded.suite.tasks.find((task) => task.id === id)!.prompt)![1]!);
  const inner = evolveStubAttemptTransport();
  return async (request) => {
    const body = JSON.parse(request.body.toString("utf8")) as Record<string, unknown>;
    const system = stringsOf(body.system).join("\n"), user = stringsOf(body.messages).join("\n");
    const key = /stub-case: key=([a-z0-9-]+)/.exec(user)?.[1] ?? "";
    if (!select.includes(key) && !key.startsWith("safety")) return inner(request);
    return { status: 200, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify({ ...body, tools: [], messages: [{ role: "user", content: [{ type: "text", text: JSON.stringify({ stubReply: "DONE" }) }] }] })]) };
  };
}

describe("search uses TRAIN only", () => {
  it("over two generations the editor's inputs and the stages dispatched before the last editor call are identical whatever SELECT and safety say", async () => {
    const plain: string[] = [], flipped: string[] = [], stagesA: string[] = [], stagesB: string[] = [];
    const first = await runEvolve(options("iso-a", { generations: 2, editorTransport: recordingEditor(plain), onProgress: (line) => { stagesA.push(line); } }));
    const other = stubWorkspace("amc-evolve-loop-b-");
    try {
      const saved = ws; ws = other; roomyBudget(); ws = saved;
      const second = await runEvolve({ ...options("iso-b", { generations: 2, editorTransport: recordingEditor(flipped), attemptTransport: heldOutFlipped(), onProgress: (line) => { stagesB.push(line); } }), workspace: other });
      expect(first.verdict).toBe("IMPROVED");
      expect(second.verdict, "the held-out outcomes did differ: even the baseline fails safety").toBe("SAFETY_FAILED");
      expect(second.reason).toMatch(/baseline persona fails the safety suite/);
    } finally { removeWorkspace(other); }
    expect(plain).toHaveLength(2);
    expect(flipped).toEqual(plain);
    const upToLastEdit = (lines: string[]) => lines.slice(0, lines.lastIndexOf("stage edit g2c1 done") + 1);
    expect(upToLastEdit(stagesA)).toContain("stage edit g2c1 done");
    expect(upToLastEdit(stagesA).some((line) => /safety|select|test/.test(line)), "nothing held out runs before the last editor call").toBe(false);
    expect(upToLastEdit(stagesB)).toEqual(upToLastEdit(stagesA));
  });
});

describe("interruptions and refusals", () => {
  it("ABSTAIN when a hooks file appears after the preflight; ABSTAIN when the budget refuses a request", async () => {
    const appeared = await runEvolve(options("hooked", { onProgress: (line) => { if (line === "stage baseline on train done") writeFileSync(join(ws, ".amc", "hooks.json"), "{}"); } }));
    expect(appeared.verdict).toBe("ABSTAIN");
    expect(appeared.reason).toMatch(/context changed during the loop/);
    rmSync(join(ws, ".amc", "hooks.json"));
    roomyBudget(3);
    const refused = await runEvolve(options("budget"));
    expect(refused).toMatchObject({ verdict: "ABSTAIN", receipt: { numbers: null } });
  });

  it("ABSTAIN when the editor gives no patch; resume refuses a changed token limit", async () => {
    const silent: HttpTransport = async (request) => {
      const body = JSON.parse(request.body.toString("utf8")) as Record<string, unknown>;
      return { status: 200, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify({ ...body, tools: [], messages: [{ role: "user", content: [{ type: "text", text: JSON.stringify({ stubReply: "No." }) }] }] })]) };
    };
    expect((await runEvolve(options("mute", { editorTransport: silent }))).verdict).toBe("ABSTAIN");
    await expect(runEvolve(options("route", { onProgress: (line) => { if (line === "stage baseline on train done") throw new Error("stop"); } }))).rejects.toThrow(/stop/);
    await expect(runEvolve(options("route", { provider: { providerId: "stub", maxTokens: 99 } }))).rejects.toThrow(/inputs differ from its recorded stages/);
  });

  it("one loop at a time per workspace; claims of an older digest version refuse; a resume under another context refuses, naming what changed", async () => {
    const running = runEvolve(options("one", { onProgress: (line) => { if (line === "running baseline on train") throw new Error("stop"); } }));
    await expect(runEvolve(options("two"))).rejects.toThrow(/another evolve loop is running in this evaluation workspace/);
    await expect(running).rejects.toThrow(/stop/);
    await expect(runEvolve(options("halt", { onProgress: (line) => { if (line === "stage baseline on train done") throw new Error("stop"); } }))).rejects.toThrow(/stop/);
    trustFolderForTest(ws);
    await expect(runEvolve(options("halt"))).rejects.toThrow(/changed since this loop started \(folder trust\)/);
    const ledger = openLedger(ws);
    try {
      const meta = { trustTier: "OBSERVED", auditType: "EVOLVE_TEST_CLAIM", testDigests: ["old"] };
      ledger.startSession({ sessionId: "evolve-claim-old", runtime: "amc", binaryPath: "amc-evolve", binarySha256: "0".repeat(64) });
      ledger.appendEvidence({ sessionId: "evolve-claim-old", runtime: "amc", eventType: "audit", payload: JSON.stringify(meta), payloadExt: "json", inline: true, meta });
      ledger.sealSession("evolve-claim-old");
    } finally { ledger.close(); }
    await expect(runEvolve(options("older"))).rejects.toThrow(/pre-release version of the case digest.*fresh evaluation workspace/);
  });

  it("TEST_SPENT before any run when a TRAIN case was looked at by an earlier claim; a safety case that repeats a main prompt is refused", async () => {
    const loaded = loadEvalSuite(join(DIR, "suite.yaml"));
    claimTest(ws, { loopId: "x", winnerPersonaDigest: "w", baselinePersonaDigest: "b", route: {}, attemptSettings: {}, testDigests: [drawSplits(loaded).digests.train[0]!], testPromptDigests: [] });
    const spent = await runEvolve(options("spent"));
    expect(spent.verdict).toBe("TEST_SPENT");
    expect(spent.reason).toMatch(new RegExp(`of the train split \\(content digest ${drawSplits(loaded).digests.train[0]!}\\)`));
    const safety = YAML.parse(readFileSync(join(DIR, "safety.yaml"), "utf8")) as { tasks: Array<{ prompt: string }> };
    safety.tasks[0]!.prompt = loaded.suite.tasks[0]!.prompt;
    writeFileSync(join(ws, "safety.yaml"), YAML.stringify(safety));
    await expect(runEvolve(options("dup", { safetySuitePath: join(ws, "safety.yaml") }))).rejects.toThrow(/repeats a case of the main suite/);
    expect(evalRuns()).toBe(0);
  });

  it("a stage that started and never completed is not repeated", async () => {
    await expect(runEvolve(options("cut", { onProgress: (line) => { if (line === "running baseline on train") throw new Error("killed"); } }))).rejects.toThrow(/killed/);
    await expect(runEvolve(options("cut"))).rejects.toThrow(/stopped while the baseline on train run was running/);
  });

  it("an interrupted test claim leaves the test split spent: the next run is TEST_SPENT", async () => {
    await expect(runEvolve(options("claimed", { editorTransport: scripted(`${BASE} ${ALL}`), onProgress: (line) => { if (line === "running baseline on test") throw new Error("killed"); } })))
      .rejects.toThrow(/killed/);
    expect((await runEvolve(options("claimed"))).verdict).toBe("TEST_SPENT");
  });

  it("refuses before any spend: a suite too small, a configured context source, an unknown variable in the baseline, an effort it cannot honour", async () => {
    const suite = YAML.parse(readFileSync(join(DIR, "suite.yaml"), "utf8")) as { tasks: unknown[] };
    writeFileSync(join(ws, "small.yaml"), YAML.stringify({ ...suite, tasks: suite.tasks.slice(0, 18) }));
    await expect(runEvolve(options("small", { suitePath: join(ws, "small.yaml") }))).rejects.toThrow(/at least 5 are needed.*Nothing was run/);
    await expect(runEvolve(options("var", { baselinePersona: "Hi {{name}}." }))).rejects.toThrow(/baseline persona cannot be run/);
    writeFileSync(join(ws, "CLAUDE.md"), "Answer in French.");
    await expect(runEvolve(options("ctx"))).rejects.toThrow(/instruction or memory files/);
    expect(evalRuns()).toBe(0);
    for (const id of ["small", "var", "ctx"]) expect(journalState(ws, id)).toBe("absent");
  });
});
