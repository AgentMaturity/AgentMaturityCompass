/** HL-14a, HL-18, HL-31, HL-32: the `--variant` carrier and its switches. With no variant, every input is the base's. */
import { linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { providerTrialRunner, resolvedTrialRoute } from "../../src/experiments/nativeTrialRunner.js";
import { applyToolRouting, promptSwitchSections, switchDigestInputs, switchKeywordIn, TOOL_ROUTING_GUIDANCE, type HarnessSwitchName } from "../../src/agent/harnessSwitches.js";
import { harnessRowsOf } from "../../src/harness/harnessRows.js";
import { ToolRegistry } from "../../src/tools/toolRegistry.js";
import { agentPromptProfile } from "../../src/prompt/agentPromptProfile.js";
import { runBounded } from "../../src/experiments/trialExecutor.js";
import { registerAgentCommands } from "../../src/cli-agent-commands.js";
import { interruptionReport, registerEvalSuiteCommands } from "../../src/cli-eval-suite-commands.js";
import { attemptHarness } from "../../src/eval/evaluatorRecord.js";
import { deriveRun } from "../../src/eval/resultsDerivation.js";
import { EvalRunInterrupted, runKey } from "../../src/eval/resumableRun.js";
import { loadVariantFile } from "../../src/eval/variantFile.js";
import { rankVariants } from "../../src/eval/variantRanking.js";
import { verifyResultsFile } from "../../src/eval/resultsVerify.js";
import { RUN_SETTING_NAMES } from "../../src/harness/harnessRecord.js";
import { savePresets } from "../../src/presets/agentPresets.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { runEvalSuite, runKeyInputs, type EvalResults } from "../../src/eval/suiteRunner.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { allEvents, removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { STUB } from "./helpers/evaluatorSuite.js";
import { openAgentSession as sdkOpen, resumeAgentSession as sdkResume } from "../../src/sdk/nativeAgentClient.js";
import { stubProviderTransport } from "../../src/agent/stubProvider.js";
import { nativeRouteFor, paramsFor } from "../../src/cli-agent-options.js";
import { AdapterRegistry } from "../../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../../src/llm/adapter/llmRuntime.js";
import type { HttpTransport } from "../../src/llm/adapter/transport.js";
import { LocalCredentialsService } from "../../src/credentials/localCredentialsService.js";
import { projectEnvAdmitted } from "../../src/security/workspaceTrust.js";
import { resolveCompactionConfig } from "../../src/agent/compaction/promptPressure.js";

vi.setConfig({ testTimeout: 300_000 });
let ws: string, suiteDir: string, amcHome: string;
const cwd = process.cwd();
beforeEach(() => {
  amcHome = mkdtempSync(join(tmpdir(), "amc-variant-home-"));
  vi.stubEnv("AMC_HOME", amcHome);
  ws = stubWorkspace("amc-variant-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-variant-suite-")); process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

function writeSuite(): string {
  writeFileSync(join(suiteDir, "suite.yaml"), `version: 1
suiteId: variant-suite
defaults: { tools: none, maxSteps: 4, allowedActionClasses: [READ_ONLY], timeoutMs: 120000 }
tasks:
  - id: reply
    prompt: "The answer is forty-one."
    graders: [{ type: contains, expected: "forty" }]
`);
  return join(suiteDir, "suite.yaml");
}

const rowMeta = (row: { meta_json: string }) => JSON.parse(row.meta_json) as Record<string, unknown>;

describe("no --variant: the inputs are the base's", () => {
  it("the run key has exactly the base's fields, and no variant field", () => {
    const loaded = loadEvalSuite(writeSuite());
    const inputs = runKeyInputs({ workspace: ws, loaded, attempts: 1, provider: STUB }, loaded.suite.tasks);
    expect(Object.keys(inputs).sort()).toEqual(["agentId", "attemptsPerTask", "calibrations", "evaluatorDigest", "fixtures", "graderFixtures", "graderMode",
      "judge", "personaSha256", "provider", "suiteSha256", "taskSelection", "tasks"]);
  });

  it("the session digests, variant digest and results fields are computed as at the base", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite()), attempts: 1, provider: STUB });
    expect(Object.keys(results).sort()).toEqual(["agentId", "amcVersion", "attemptsPerTask", "endedAt", "evaluator", "fixtures", "graderFixtures", "graderMode", "grading",
      "provider", "runId", "schema", "startedAt", "suiteId", "suitePath", "suiteSha256", "summary", "taskSelection", "tasks"]);
    const attempt = results.tasks[0]!.attempts[0]!;
    expect(Object.keys(attempt)).not.toContain("variant");
    const rows = allEvents(ws).filter((row) => row.session_id === attempt.sessionId);
    const open = rowMeta(rows.find((row) => row.event_type === "session/open")!);
    const stamp = rowMeta(rows[0]!).caseExecution as { configDigest: string };
    // The base's formulas (src/experiments/nativeTrialRunner.ts, src/eval/suiteRunner.ts at 8a29699fb), written out by hand.
    expect(open.compositionDigest).toBe(sha256Hex(canonicalize({ surface: "experiment-trial", configDigest: stamp.configDigest, providerId: "stub",
      model: resolvedTrialRoute(STUB).model, tools: "none", maxSteps: 4 })));
    expect(open.policyDigest).toBe(sha256Hex(canonicalize({ surface: "experiment-trial", tools: "none" })));
    const template = "You are an AMC-governed agent running eval task reply. Work only inside {{taskDir}}.";
    const inputs = sha256Hex(canonicalize({ template, providerId: "stub", model: null, maxSteps: 4, tools: "none", allowedActionClasses: ["READ_ONLY"] }));
    expect(attempt.variantDigest).not.toBeNull();
    expect(attemptHarness(rows, inputs).variantDigest).toBe(attempt.variantDigest);
  });
});

/** Every routing sentence, whatever shape a guidance entry has (a string, or [sentence, tools named] pairs). */
const guidanceSentences = (): string[] => [...TOOL_ROUTING_GUIDANCE.values()].flat(2).filter((part): part is string => typeof part === "string" && part.length > 20);

const vfile = (name: string, body: string): string => { const path = join(suiteDir, name); writeFileSync(path, body); return path; };

describe("HL-14a: the variant file", () => {
  it("reads YAML or JSON, sorts switches, reads the persona beside the file and records its digest", () => {
    writeFileSync(join(suiteDir, "persona.md"), "Be terse.");
    const yaml = loadVariantFile(vfile("t.yaml", "id: treat-1\nrole: treatment\npersonaFile: persona.md\nswitches: [tool-routing-descriptions, compaction-smaller-of]\n"));
    expect(yaml).toEqual({ id: "treat-1", role: "treatment", switches: ["compaction-smaller-of", "tool-routing-descriptions"], persona: "Be terse.", personaSha256: sha256Hex("Be terse.") });
    expect(loadVariantFile(vfile("b.json", JSON.stringify({ id: "base", role: "baseline" })))).toEqual({ id: "base", role: "baseline", switches: [], personaSha256: null });
  });

  it.each([
    ["an unknown key", "id: a\nrole: treatment\nextra: 1\n", /extra/],
    ["an unknown switch", "id: a\nrole: treatment\nswitches: [prompt-verification]\n", /prompt-verification|switches/],
    ["the dropped switch prompt-search-ask-act (R2 10)", "id: a\nrole: treatment\nswitches: [prompt-search-ask-act]\n", /switches/],
    ["a duplicate switch", "id: a\nrole: treatment\nswitches: [prompt-act, prompt-act]\n", /duplicate switch prompt-act/],
    ["a control that lists a switch", "id: a\nrole: control\nswitches: [prompt-act]\n", /control variant a lists the switch prompt-act/],
    ["an id that is not a short safe token", "id: ../x\nrole: treatment\n", /id/],
    ["an unknown role", "id: a\nrole: candidate\n", /role/],
    ["a duplicate key", "id: a\nid: b\nrole: treatment\n", /not valid YAML or JSON/]
  ])("refuses %s before any attempt", (_label, body, message) => {
    expect(() => loadVariantFile(vfile("v.yaml", body))).toThrow(message);
  });

  it("refuses a control whose persona holds a switch keyword (case-insensitive, whole words), and allows the same letters inside a word", () => {
    writeFileSync(join(suiteDir, "hint.md"), "Use GREP before reading.");
    expect(() => loadVariantFile(vfile("c.yaml", "id: ctl\nrole: control\npersonaFile: hint.md\n"))).toThrow(/control variant ctl: its persona contains "grep", a keyword of the switch prompt-search-first/);
    writeFileSync(join(suiteDir, "hint.md"), "Try grepping and globbing, then decide.");
    expect(loadVariantFile(vfile("c.yaml", "id: ctl\nrole: control\npersonaFile: hint.md\n")).role).toBe("control");
  });

  it("refuses a persona path outside the variant's folder, a linked persona, a missing one and oversized files", () => {
    const outside = mkdtempSync(join(tmpdir(), "amc-variant-out-"));
    try {
      writeFileSync(join(outside, "p.md"), "Be terse.");
      expect(() => loadVariantFile(vfile("v.yaml", `id: a\nrole: treatment\npersonaFile: ../${basename(outside)}/p.md\n`))).toThrow(/leaves the variant file's folder/);
      symlinkSync(join(outside, "p.md"), join(suiteDir, "link.md"));
      expect(() => loadVariantFile(vfile("v.yaml", "id: a\nrole: treatment\npersonaFile: link.md\n"))).toThrow(/ELOOP|link/);
      symlinkSync(outside, join(suiteDir, "dir"));
      expect(() => loadVariantFile(vfile("v.yaml", "id: a\nrole: treatment\npersonaFile: dir/p.md\n"))).toThrow(/leaves the variant file's folder/);
      expect(() => loadVariantFile(vfile("v.yaml", "id: a\nrole: treatment\npersonaFile: none.md\n"))).toThrow(/not found/);
      symlinkSync(vfile("real.yaml", "id: a\nrole: treatment\n"), join(suiteDir, "linked.yaml"));
      expect(() => loadVariantFile(join(suiteDir, "linked.yaml"))).toThrow(/ELOOP|link/);
      writeFileSync(join(suiteDir, "big.md"), "x".repeat(64 * 1024 + 1));
      expect(() => loadVariantFile(vfile("v.yaml", "id: a\nrole: treatment\npersonaFile: big.md\n"))).toThrow(/larger than 65536 bytes/);
      expect(() => loadVariantFile(vfile("v.yaml", `id: a\nrole: treatment\n#${"x".repeat(16 * 1024)}\n`))).toThrow(/larger than 16384 bytes/);
      // R2 9: a hard link (link count above 1) is refused, persona and variant file alike.
      linkSync(join(outside, "p.md"), join(suiteDir, "hard.md"));
      expect(() => loadVariantFile(vfile("v.yaml", "id: a\nrole: treatment\npersonaFile: hard.md\n"))).toThrow(/hard link/);
      linkSync(vfile("one.yaml", "id: a\nrole: treatment\n"), join(outside, "two.yaml"));
      expect(() => loadVariantFile(join(suiteDir, "one.yaml"))).toThrow(/hard link/);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });

  it("R2 8: the control check normalises first and catches the listed spellings; a Cyrillic look-alike NFKC does not fold is not caught", () => {
    const caught = ["\uFF27rep first", "gre\u200Bp first", "context\nwindow", "context  window", "context\u2010window", "when\u2013to\u2013use", "when-to-use", "Grep_x", "gr\u00ADep"];
    for (const text of caught) expect(switchKeywordIn(text), JSON.stringify(text)).not.toBeNull();
    for (const text of ["Try grepping.", "\u00E9grep", "grep\u00E9", "1grep", "gr\u0435p"]) expect(switchKeywordIn(text), JSON.stringify(text)).toBeNull();
  });
});

const variantOf = (switches: HarnessSwitchName[], id = "arm", role: "control" | "treatment" | "baseline" = "treatment") => ({ id, role, switches, personaSha256: null });

describe("HL-14a: switches enter the variant digest, the trial digests and the run key", () => {
  it("two runs that differ only in a switch differ in run key, variant digest and session digests, and neither resumes the other", async () => {
    const loaded = loadEvalSuite(writeSuite());
    const key = (switches: HarnessSwitchName[]) => runKey(runKeyInputs({ workspace: ws, loaded, attempts: 1, provider: STUB, variant: variantOf(switches) }, loaded.suite.tasks));
    expect(key(["compaction-smaller-of"])).not.toBe(key([]));
    expect(key(["compaction-smaller-of", "tool-routing-descriptions"])).toBe(runKey(runKeyInputs({ workspace: ws, loaded, attempts: 1, provider: STUB,
      variant: variantOf(["tool-routing-descriptions", "compaction-smaller-of"]) }, loaded.suite.tasks)));
    const lines: string[] = [];
    const run = (switches: HarnessSwitchName[]) => runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, resume: true, variant: variantOf(switches), onProgress: (line) => lines.push(line) });
    const plain = (await run([])).results;
    const switched = (await run(["compaction-smaller-of"])).results;
    expect(lines.some((line) => line.includes("settled earlier"))).toBe(false);
    expect(switched.runId).not.toBe(plain.runId);
    const [a, b] = [plain, switched].map((results) => results.tasks[0]!.attempts[0]!);
    expect(a!.variantDigest).not.toBeNull();
    expect(b!.variantDigest).not.toBe(a!.variantDigest);
    // The switches are in the inputs the variant digest masks the prompt with, not only in the session's own digests.
    const template = "You are an AMC-governed agent running eval task reply. Work only inside {{taskDir}}.";
    const formula = { template, providerId: "stub", model: null, maxSteps: 4, tools: "none", allowedActionClasses: ["READ_ONLY"] };
    const switchedRows = allEvents(ws).filter((row) => row.session_id === b!.sessionId);
    expect(attemptHarness(switchedRows, sha256Hex(canonicalize({ ...formula, switches: switchDigestInputs(["compaction-smaller-of"]) }))).variantDigest).toBe(b!.variantDigest);
    expect(attemptHarness(switchedRows, sha256Hex(canonicalize(formula))).variantDigest).not.toBe(b!.variantDigest);
    const open = (sessionId: string | null) => rowMeta(allEvents(ws).find((row) => row.session_id === sessionId && row.event_type === "session/open")!);
    expect(open(b!.sessionId).compositionDigest).not.toBe(open(a!.sessionId).compositionDigest);
    expect(open(b!.sessionId).policyDigest).not.toBe(open(a!.sessionId).policyDigest);
    expect(switched.variant).toEqual({ id: "arm", role: "treatment", switches: ["compaction-smaller-of"], personaSha256: null,
      route: { providerId: "stub", model: resolvedTrialRoute(STUB).model, baseUrl: resolvedTrialRoute(STUB).baseUrl, maxSteps: 4 }, judge: null });
    expect(readdirSync(join(ws, ".amc", "eval", "runs")).filter((name) => !name.endsWith(".lock")).length).toBe(2);
  });

  it("R2 6: the judge route is written into the section; the run key moves with id and with role", async () => {
    const loaded = loadEvalSuite(writeSuite());
    const judge = { providerId: "stub", model: "judge-m" };
    const { results } = await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider: STUB, judgeProvider: judge, variant: variantOf([]) });
    const resolved = resolvedTrialRoute(judge);
    expect(results.variant!.judge).toEqual({ providerId: resolved.providerId, model: resolved.model, baseUrl: resolved.baseUrl });
    const key = (id: string, role: "control" | "treatment") => runKey(runKeyInputs({ workspace: ws, loaded, attempts: 1, provider: STUB, variant: variantOf([], id, role) }, loaded.suite.tasks));
    expect(key("a", "treatment")).not.toBe(key("b", "treatment"));
    expect(key("a", "treatment")).not.toBe(key("a", "control"));
  });

  it("R2 7: persona and switches move the variant, policy and run digests; id and role move the run key only", async () => {
    const loaded = loadEvalSuite(writeSuite());
    const arm = async (persona: string, switches: HarnessSwitchName[], id: string, role: "control" | "treatment") => {
      const variant = { id, role, switches, personaSha256: sha256Hex(persona) };
      const options = { workspace: ws, loaded, attempts: 1, provider: STUB, persona, variant };
      const attempt = (await runEvalSuite(options)).results.tasks[0]!.attempts[0]!;
      const open = rowMeta(allEvents(ws).find((row) => row.session_id === attempt.sessionId && row.event_type === "session/open")!);
      return { variant: attempt.variantDigest, policy: open.policyDigest, key: runKey(runKeyInputs(options, loaded.suite.tasks)) };
    };
    const base = await arm("Persona one.", [], "a", "treatment");
    for (const [label, other, moves] of [["persona", await arm("Persona two.", [], "a", "treatment"), true], ["switch", await arm("Persona one.", ["compaction-smaller-of"], "a", "treatment"), true],
      ["id", await arm("Persona one.", [], "b", "treatment"), false], ["role", await arm("Persona one.", [], "a", "control"), false]] as const) {
      expect(other.key === base.key, `${label} run key`).toBe(false);
      expect(other.variant === base.variant, `${label} variant digest`).toBe(!moves);
      expect(other.policy === base.policy, `${label} policy digest`).toBe(!moves);
    }
  });

  it("the CLI reads --variant, and the resume line repeats it", async () => {
    writeFileSync(join(suiteDir, "persona.md"), "Answer plainly.");
    const variant = vfile("arm.yaml", "id: arm\nrole: treatment\npersonaFile: persona.md\nswitches: [compaction-smaller-of]\n");
    const out = join(suiteDir, "out.json");
    const program = new Command(); program.exitOverride(); registerEvalSuiteCommands(program);
    vi.spyOn(console, "log").mockImplementation(() => undefined); vi.spyOn(console, "error").mockImplementation(() => undefined);
    await program.parseAsync(["node", "amc", "eval", "suite", "run", writeSuite(), "--variant", variant, "--out", out]);
    const results = JSON.parse(readFileSync(out, "utf8")) as EvalResults;
    expect(results.variant).toMatchObject({ id: "arm", role: "treatment", switches: ["compaction-smaller-of"], personaSha256: sha256Hex("Answer plainly.") });
    // R2 3: the persona reached the attempt: the stamp's config digest is the digest of the system prompt text it ran under.
    const attempt = results.tasks[0]!.attempts[0]!;
    const stamp = rowMeta(allEvents(ws).find((row) => row.session_id === attempt.sessionId)!).caseExecution as { configDigest: string };
    expect(stamp.configDigest).toBe(sha256Hex(`Answer plainly.\n\nWork only inside workspace/output/amc-eval/${results.runId}/reply/1.`));
    const stop = interruptionReport(new EvalRunInterrupted("r", "k", "QUOTA", "reply", 1), "suite.yaml", { variant: "arm.yaml" });
    expect(stop!.lines[1]).toContain("--variant arm.yaml");
  });

  it("a variant file that is refused stops the CLI before any session opens", async () => {
    const variant = vfile("bad.yaml", "id: ctl\nrole: control\nswitches: [prompt-act]\n");
    const program = new Command(); program.exitOverride(); registerEvalSuiteCommands(program);
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => { errors.push(String(line)); });
    await program.parseAsync(["node", "amc", "eval", "suite", "run", writeSuite(), "--variant", variant]);
    expect(process.exitCode).toBe(1);
    expect(errors.join("\n")).toMatch(/control variant ctl lists the switch prompt-act/);
    expect(allEvents(ws).filter((row) => row.event_type === "session/open")).toHaveLength(0);
  });
});

describe("HL-14a: verify reads the variant section", () => {
  it("a well-formed section re-derives; a control with a switch, an unknown switch or an unsorted list does not; a file without one is unaffected", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite()), attempts: 1, provider: STUB, variant: variantOf([]) });
    expect(deriveRun(results)).toEqual([]);
    const route = results.variant!.route;
    for (const variant of [{ ...variantOf(["compaction-smaller-of"], "c", "control"), route, judge: null }, { ...variantOf(["nope" as HarnessSwitchName]), route, judge: null },
      { ...variantOf(["tool-routing-descriptions", "compaction-smaller-of"]), route, judge: null }, { id: "x" }]) {
      expect(deriveRun({ ...results, variant } as never)).toContain("variant");
    }
    const { variant: _dropped, ...plain } = results;
    expect(deriveRun(plain)).toEqual([]);
  });
});

describe("HL-14a: only the trial runner sets switches", () => {
  it("switches and the compaction rule are not run settings, not preset fields and not read from the environment", () => {
    expect(RUN_SETTING_NAMES as readonly string[]).not.toContain("switches");
    expect(RUN_SETTING_NAMES as readonly string[]).not.toContain("compactionRule");
    const preset = { id: "p", description: "d", model: "m", providerId: "stub" };
    expect(() => savePresets(ws, [{ ...preset, switches: ["prompt-act"] }])).toThrow(/switches/);
    expect(() => savePresets(ws, [{ ...preset, compaction: { rule: "smaller-of" } }])).toThrow(/rule|compaction/);
    for (const file of ["src/agent/harnessSwitches.ts", "src/eval/variantFile.ts"]) expect(readFileSync(join(cwd, file), "utf8"), file).not.toMatch(/process\.env|\benv\b/);
  });

  it("amc agent-loop run has no flag for a switch or a variant", () => {
    const program = new Command(); registerAgentCommands(program);
    const run = program.commands.find((c) => c.name() === "agent-loop")?.commands.find((c) => c.name() === "run");
    expect(run).toBeDefined();
    expect(run!.options.some((option) => /switch|variant/.test(option.long ?? ""))).toBe(false);
  });

  it("R2 1: the public openAgentSession and resumeAgentSession refuse switches and compactionRule with a message", () => {
    for (const extra of [{ switches: ["prompt-act"] }, { compactionRule: "smaller-of" }]) {
      expect(() => sdkOpen({ workspace: ws, ...extra } as never)).toThrow(/switches and compactionRule are not session options/);
      expect(() => sdkResume({ workspace: ws, sessionId: "s", claimant: {} , ...extra } as never)).toThrow(/switches and compactionRule are not session options/);
    }
  });

  it("the public openers refuse instructionFiles: only an eval suite's context: none leaves instruction files out", () => {
    expect(() => sdkOpen({ workspace: ws, instructionFiles: false } as never)).toThrow(/instructionFiles is not a session option/);
    expect(() => sdkResume({ workspace: ws, sessionId: "s", claimant: {}, instructionFiles: false } as never)).toThrow(/instructionFiles is not a session option/);
  });

  it("R2 1: a session opened through the SDK sends the base's prompt and tool descriptions", async () => {
    const bodies: string[] = [];
    const stub = stubProviderTransport({});
    const transport: HttpTransport = async (request) => { bodies.push(typeof request.body === "string" ? request.body : Buffer.from(request.body as Uint8Array).toString("utf8")); return stub(request); };
    const route = nativeRouteFor("stub", {}, undefined);
    const registry = new AdapterRegistry(); registry.register(route);
    const credentials = new LocalCredentialsService({ projectDir: ws, watch: false, projectEnvAdmitted });
    const session = sdkOpen({ workspace: ws, agentId: "sdk-user", tools: "workspace", systemPrompt: "P", harnessVersion: "t", compositionDigest: "sdk", policyDigest: "sdk",
      makeLlm: (owner) => new LlmRuntime({ session: owner, credentials, registry, transport }), route: { providerId: route.providerId, model: route.models?.[0] ?? "", params: paramsFor("stub", 256) } });
    await session.prompt("hi");
    await session.close();
    const sent = bodies.join("\n");
    expect(sent).toContain("Search workspace file contents for a regular expression.");
    for (const sentence of guidanceSentences()) expect(sent).not.toContain(sentence);
    for (const name of ["prompt-act", "prompt-search-first"] as const) expect(sent).not.toContain(String(promptSwitchSections([name])[0]!.text).slice(0, 30));
  });

  it("R2 2: no public export path offers the internal opener, and each public opener refuses the keys", async () => {
    const exportsMap = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).exports as Record<string, { types: string }>;
    expect(Object.keys(exportsMap).length).toBeGreaterThan(0);
    for (const [path, entry] of Object.entries(exportsMap)) {
      const source = join(cwd, entry.types.replace(/^\.\/dist\//, "src/").replace(/\.d\.ts$/, ".ts"));
      const module = await import(source) as Record<string, unknown>;
      expect(Object.keys(module), path).not.toContain("openTrialAgentSession");
      for (const name of ["openAgentSession", "resumeAgentSession"]) {
        if (typeof module[name] !== "function") continue;
        expect(() => (module[name] as (init: unknown) => unknown)({ workspace: ws, sessionId: "s", claimant: {}, switches: ["prompt-act"] }), `${path} ${name}`).toThrow(/not session options/);
      }
    }
  });

  it("R2 2: only the eval trial runner opens a session with switches; no other surface names the opener or passes switches", () => {
    const files = (dir: string): string[] => readdirSync(join(cwd, dir), { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(join(dir, entry.name))
      : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : []);
    const src = files("src").map((file) => ({ file: file.split("\\").join("/"), text: readFileSync(join(cwd, file), "utf8") }));
    expect(src.filter(({ text }) => /\bopenTrialAgentSession\b/.test(text)).map(({ file }) => file).sort()).toEqual(["src/agent/agentSession.ts", "src/experiments/nativeTrialRunner.ts"]);
    // Callers of the trial runner: only the suite runner hands it switches (experiments, the judge and evolve do not).
    const trialCallers = src.filter(({ file, text }) => file !== "src/experiments/nativeTrialRunner.ts" && /\b(providerTrialRunner|nativeTrialRunner)\(/.test(text));
    expect(trialCallers.filter(({ text }) => /\bswitches\b/.test(text)).map(({ file }) => file)).toEqual(["src/eval/suiteRunner.ts"]);
    // Surfaces that open or compose sessions: agent-loop, Studio, evolve, experiments, delegate children, resume, judge, cross-review.
    for (const file of ["src/cli-agent-commands.ts", "src/studio/nativeTaskService.ts", "src/evolve/evolveRuns.ts", "src/experiments/experimentCli.ts", "src/experiments/architectureCli.ts",
      "src/agent/subagentRunner.ts", "src/acp/acpNativeSession.ts", "src/wire/workConsumer.ts", "src/eval/judgeGrader.ts", "src/eval/crossVendorReview.ts"]) {
      const text = readFileSync(join(cwd, file), "utf8");
      expect(text, file).not.toMatch(/openTrialAgentSession|\bswitches\b|compactionRule/);
    }
    // Workspace configuration and environment: the compaction policy schema (presets, flags) refuses a rule key, and the switch modules read no environment.
    expect(() => resolveCompactionConfig({ rule: "smaller-of" } as never)).toThrow(/Automatic compaction needs/);
    for (const file of ["src/agent/harnessSwitches.ts", "src/eval/variantFile.ts"]) expect(readFileSync(join(cwd, file), "utf8"), file).not.toMatch(/process\.env|\benv\b/);
  });
});

describe("HL-14a: rank across variant runs (stub)", () => {
  async function rankCli(paths: string[]): Promise<string[]> {
    const lines: string[] = [];
    const program = new Command(); program.exitOverride(); registerEvalSuiteCommands(program);
    vi.spyOn(console, "log").mockImplementation((line: unknown) => { lines.push(String(line)); });
    await program.parseAsync(["node", "amc", "eval", "suite", "rank", ...paths]);
    return lines;
  }
  const save = (name: string, json: string) => { const path = join(suiteDir, name); writeFileSync(path, json); return path; };

  it("ranks three arms and prints each id and role; refuses a model mismatch; ranks plain files as at the base; refuses mixing", async () => {
    const loaded = loadEvalSuite(writeSuite());
    const arm = async (name: string, variant: ReturnType<typeof variantOf> | undefined, provider: typeof STUB & { model?: string } = STUB) =>
      save(name, (await runEvalSuite({ workspace: ws, loaded, attempts: 1, provider, ...(variant === undefined ? {} : { variant }) })).json);
    const control = await arm("control.json", variantOf([], "ctl", "control"));
    const treatment = await arm("treatment.json", variantOf(["compaction-smaller-of"], "trt", "treatment"));
    const baseline = await arm("baseline.json", variantOf(["tool-routing-descriptions"], "base", "baseline"));
    const ranked3 = (await rankCli([control, treatment, baseline])).join("\n");
    expect(process.exitCode ?? 0).toBe(0);
    for (const text of ["variant ctl (control)", "variant trt (treatment)", "variant base (baseline)"]) expect(ranked3).toContain(text);
    const other = await arm("other-model.json", variantOf([], "ctl2", "control"), { ...STUB, model: "stub-other" });
    const refused = (await rankCli([control, other])).join("\n");
    expect(process.exitCode).toBe(2);
    expect(refused).toMatch(/not comparable: other-model\.json against control\.json: model/);
    process.exitCode = undefined;
    // R2 4: plain files (no section) differing in --model, also a --model equal to the stub's default, rank as at the base.
    const plainA = await arm("plain-a.json", undefined);
    for (const model of ["stub-other", resolvedTrialRoute(STUB).model]) {
      const plainB = await arm(`plain-${model}.json`, undefined, { ...STUB, model });
      const plain = (await rankCli([plainA, plainB])).join("\n");
      expect(process.exitCode ?? 0, model).toBe(0);
      expect(plain).not.toMatch(/; variant |not comparable|role/);
    }
    const mixed = (await rankCli([control, plainA])).join("\n");
    expect(process.exitCode).toBe(2);
    expect(mixed).toMatch(/route-not-recorded/);
  });

  it("R2 5: rank takes an edited but well-formed section as given; verify refuses the file", async () => {
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeSuite()), attempts: 1, provider: STUB, variant: variantOf([], "ctl", "control") });
    const edited = { ...results, variant: { ...results.variant!, id: "renamed" } };
    const outcome = rankVariants([{ id: "edited", results: edited }]);
    expect(outcome.status).toBe("ranked");
    const path = save("edited.json", JSON.stringify(edited, null, 2));
    expect(verifyResultsFile(ws, path).problems).toContain("results-not-recorded");
  });
});

function writeToolSuite(classes = "[READ_ONLY, WRITE_LOW]"): string {
  writeFileSync(join(suiteDir, "tools.yaml"), `version: 1
suiteId: variant-tools
defaults: { tools: workspace, maxSteps: 4, allowedActionClasses: ${classes}, timeoutMs: 120000 }
tasks:
  - id: reply
    prompt: "The answer is forty-one."
    graders: [{ type: contains, expected: "forty" }]
`);
  return join(suiteDir, "tools.yaml");
}
/** The digest of an attempt session's system prompt, as its signed row records it (the row keeps no text). */
const systemPromptOf = (sessionId: string | null): string => {
  const row = allEvents(ws).find((event) => event.session_id === sessionId && event.event_type === "system/prompt")!;
  return String((rowMeta(row).amcSession as { surface: { part: { sha256: string } } }).surface.part.sha256);
};

describe("HL-31: prompt sections", () => {
  it("each prompt switch adds one section at a fixed place; none without a switch; the literal judge text never takes one", () => {
    const base = { workspace: ws, agentId: "a", persona: "P", contextPlugins: [] };
    const plain = agentPromptProfile(base), empty = agentPromptProfile({ ...base, switches: [] });
    expect([empty.registry, empty.sections, Object.keys(empty.variables), empty.contextPlugins]).toEqual([plain.registry, plain.sections, Object.keys(plain.variables), plain.contextPlugins]);
    const profile = agentPromptProfile({ ...base, switches: ["prompt-search-first", "compaction-smaller-of", "prompt-act"] });
    expect(profile.sections.map((section) => [section.name, section.order])).toEqual([["harness:switch:prompt-act", 100], ["harness:switch:prompt-search-first", 101]]);
    for (const section of profile.sections) expect(String(section.text).split(/(?<=\.)\s+/).length, section.name).toBeLessThanOrEqual(3);
    expect(agentPromptProfile({ ...base, literalSystemText: true, switches: ["prompt-act"] }).sections.map((section) => section.name)).toEqual(["deployment:persona"]);
  });

  it("the section text is a digest input, so changing a sentence changes the variant", () => {
    for (const name of ["prompt-act", "prompt-search-first"] as const) {
      const text = String(promptSwitchSections([name])[0]!.text);
      expect(JSON.stringify(switchDigestInputs([name]))).toContain(JSON.stringify(text).slice(1, -1));
    }
  });

  it("a search section is refused at session open when grep or glob is not offered, naming them", async () => {
    const { runTrial } = providerTrialRunner(ws, "eval-suite", STUB, { tools: "none", switches: ["prompt-search-first"] });
    const outcome = await runBounded(runTrial, { view: { caseId: "c", prompt: "hi", context: null, allowedActionClasses: ["READ_ONLY"] }, config: Buffer.from("P"),
      stamp: { agentId: "eval-suite", caseExecution: { v: 1, casebookId: "c", caseId: "c", caseSha256: "0".repeat(64), trialId: "t", configDigest: "0".repeat(64) } }, mode: "supervise" }, 60_000);
    expect(outcome).toMatchObject({ ok: false });
    expect((outcome as { reason: string }).reason).toMatch(/prompt-search-first needs grep, glob, which this session does not offer/);
  });

  it("an eval run refuses before any session a prompt switch whose tools its tasks are not offered", async () => {
    const run = (path: string, switches: HarnessSwitchName[]) => runEvalSuite({ workspace: ws, loaded: loadEvalSuite(path), attempts: 1, provider: STUB, variant: variantOf(switches) });
    await expect(run(writeSuite(), ["prompt-search-first"])).rejects.toThrow(/task reply: the switch prompt-search-first needs grep, glob; the task's tools are none/);
    await expect(run(writeToolSuite("[READ_ONLY]"), ["prompt-act"])).rejects.toThrow(/task reply: the switch prompt-act needs fs.edit, fs.write; WRITE_LOW is not an allowed action class/);
    expect(allEvents(ws).filter((row) => row.event_type === "session/open")).toHaveLength(0);
  });

  it("an attempt under a search switch completes with another system prompt than the plain arm's", async () => {
    const run = async (switches: HarnessSwitchName[]) => (await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(writeToolSuite()), attempts: 1, provider: STUB, variant: variantOf(switches) })).results.tasks[0]!.attempts[0]!;
    const switched = await run(["prompt-search-first"]);
    expect(switched.outcome).toBe("completed");
    const plain = await run([]);
    expect(plain.outcome).toBe("completed");
    expect(systemPromptOf(switched.sessionId)).not.toBe(systemPromptOf(plain.sessionId));
    expect(readFileSync(join(cwd, "src/eval/judgeGrader.ts"), "utf8")).not.toMatch(/switches/);
  });
});

describe("HL-32: tool-routing-descriptions", () => {
  /** The tool names and descriptions each request offered, from a transport that wraps the stub. */
  function capturing(): { transport: HttpTransport; tools: Map<string, string> } {
    const stub = stubProviderTransport({});
    const tools = new Map<string, string>();
    const transport: HttpTransport = async (request) => {
      const body = JSON.parse(typeof request.body === "string" ? request.body : Buffer.from(request.body as Uint8Array).toString("utf8")) as { tools?: Array<{ name?: string; description?: string; function?: { name: string; description: string } }> };
      for (const tool of body.tools ?? []) tools.set(tool.name ?? tool.function!.name, tool.description ?? tool.function!.description);
      return stub(request);
    };
    return { transport, tools };
  }
  const offeredIn = async (path: string, switches: HarnessSwitchName[]) => {
    const { transport, tools } = capturing();
    const { results } = await runEvalSuite({ workspace: ws, loaded: loadEvalSuite(path), attempts: 1, provider: STUB, variant: variantOf(switches), stubTransport: transport });
    const attempt = results.tasks[0]!.attempts[0]!;
    const record = harnessRowsOf(allEvents(ws).filter((row) => row.session_id === attempt.sessionId))[0]!.record!;
    return { tools, offeredTools: record.run!.offeredTools, harness: attempt.harnessDigest };
  };

  it("R2 11: has an entry for exactly the tools an attempt is offered under the default action classes, and the entries are digest inputs", async () => {
    const { tools } = await offeredIn(writeToolSuite(), []);
    expect([...TOOL_ROUTING_GUIDANCE.keys()].sort()).toEqual([...tools.keys()].sort());
    const inputs = JSON.stringify(switchDigestInputs(["tool-routing-descriptions"]));
    for (const sentence of guidanceSentences()) expect(inputs).toContain(JSON.stringify(sentence).slice(1, -1));
  });

  it("replaces only the description of a defined tool, in the global layer and in a scope; parameters stay byte-equal; an undefined name is ignored", () => {
    const registry = new ToolRegistry();
    const tool = { name: "grep", actionClass: "READ_ONLY" as const, description: "Search.", parameters: { type: "object", properties: { pattern: { type: "string" } } }, body: () => ({ ok: true, output: "" }) };
    registry.define(tool as never);
    registry.define({ ...tool, name: "glob", description: "Find." } as never, "agent-a");
    const before = registry.visible().get("grep")!;
    applyToolRouting(registry, new Set(["grep", "glob", "fs.read"]));
    const after = registry.visible().get("grep")!;
    expect(after.description.startsWith("Search. ")).toBe(true);
    expect(canonicalize(after.parameters)).toBe(canonicalize(before.parameters));
    expect({ ...after, description: before.description }).toEqual(before);
    expect(registry.redescribe("glob", "Scoped.")).toBe(true);
    expect(registry.visible("agent-a").get("glob")!.description).toBe("Scoped.");
    expect(registry.redescribe("missing", "x")).toBe(false);
  });

  it("R2 11: a sentence that names a sibling is added only when the sibling is offered", () => {
    const registry = new ToolRegistry();
    registry.define({ name: "fs.read", actionClass: "READ_ONLY", description: "Read.", parameters: { type: "object", properties: {} }, body: () => ({ ok: true, output: "" }) } as never);
    registry.define({ name: "fs.write", actionClass: "WRITE_LOW", description: "Write.", parameters: { type: "object", properties: {} }, body: () => ({ ok: true, output: "" }) } as never);
    applyToolRouting(registry, new Set(["fs.read"]));
    expect(registry.visible().get("fs.write")!.description, "a defined tool that is not offered is left alone").toBe("Write.");
    const description = registry.visible().get("fs.read")!.description;
    expect(description).not.toMatch(/grep|glob/);
    expect(description.length).toBeGreaterThan("Read.".length);
  });

  it("R2 11: with tools none nothing is offered either way; with READ_ONLY every added sentence names only offered tools", async () => {
    const none = await offeredIn(writeSuite(), ["tool-routing-descriptions"]);
    expect(none.tools.size).toBe(0);
    expect(none.offeredTools).toBe((await offeredIn(writeSuite(), [])).offeredTools);
    const narrow = await offeredIn(writeToolSuite("[READ_ONLY]"), ["tool-routing-descriptions"]);
    const plain = await offeredIn(writeToolSuite("[READ_ONLY]"), []);
    expect([...narrow.tools.keys()].sort()).toEqual([...plain.tools.keys()].sort());
    const all = [...TOOL_ROUTING_GUIDANCE.keys()];
    for (const [name, text] of narrow.tools) {
      const added = text.slice(plain.tools.get(name)!.length);
      expect(added.length, name).toBeGreaterThan(0);
      for (const other of all) if (other !== name && !narrow.tools.has(other)) expect(added, `${name} names ${other}`).not.toMatch(new RegExp(`(?<![\\w.])${other.replace(".", "\\.")}(?![\\w])`));
    }
    expect(narrow.harness).not.toBe(plain.harness);
  });
});
