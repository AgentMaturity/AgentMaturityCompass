import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { ToolRegistry, defineTool } from "../src/tools/toolRegistry.js";
import { RUN_CODE_TOOL, ToolPipeline } from "../src/tools/toolPipeline.js";
import { registerCodeTransport } from "../src/codemode/runCodeTool.js";
import { fsTools } from "../src/tools/builtin/fsTools.js";
import { ReadBeforeEditLedger } from "../src/tools/builtin/readBeforeEdit.js";
import { budgetGuard, runtimeFirewallGuard, writeContentGuard } from "../src/tools/guards/policyGuards.js";
import { toolsConfigSchema } from "../src/toolhub/toolsSchema.js";
import type { VerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";

/**
 * AMC's policy engines deciding real tool calls.
 *
 * These drive signed workspace state and real ledger events rather than stubs,
 * because the thing being tested is precisely that the guard reads the same
 * evidence the reporting commands read. A stubbed engine would pass against a
 * guard wired to nothing.
 */
const PASS = "tool-policy-guards-pass";
const AGENT = "default";
const roots: string[] = [];

async function withWorkspace(fn: (workspace: string) => Promise<void>): Promise<void> {
  const prior = process.env["AMC_VAULT_PASSPHRASE"];
  const priorFlag = process.env["AMC_FIREWALL_ENABLED"];
  process.env["AMC_VAULT_PASSPHRASE"] = PASS;
  delete process.env["AMC_FIREWALL_ENABLED"];
  const workspace = mkdtempSync(join(tmpdir(), "amc-tool-guards-"));
  roots.push(workspace);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initBudgets(workspace, AGENT);
  try {
    // Awaited, not returned. A synchronous finally would delete the workspace
    // before an async body ever touched it — and every guard here would then
    // deny for the wrong reason, which is a green test proving nothing.
    await fn(workspace);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    if (prior === undefined) delete process.env["AMC_VAULT_PASSPHRASE"];
    else process.env["AMC_VAULT_PASSPHRASE"] = prior;
    if (priorFlag === undefined) delete process.env["AMC_FIREWALL_ENABLED"];
    else process.env["AMC_FIREWALL_ENABLED"] = priorFlag;
  }
}

let sessionSeq = 0;

function spendDeployBudget(workspace: string, count: number): void {
  const sessionId = `spend-${(sessionSeq += 1)}`;
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({ sessionId, runtime: "amc", binaryPath: "b", binarySha256: "0".repeat(64) });
    for (let i = 0; i < count; i += 1) {
      ledger.appendEvidence({
        sessionId,
        runtime: "amc",
        eventType: "tool_action",
        payload: JSON.stringify({ effectiveMode: "EXECUTE", actionClass: "DEPLOY" }),
        inline: true,
        meta: { agentId: AGENT }
      });
    }
    ledger.sealSession(sessionId);
  } finally {
    ledger.close();
  }
}

function pipelineWith(workspace: string, guards: "firewall" | "budget" | "both"): ToolPipeline {
  const registry = new ToolRegistry();
  registry.define(defineTool({
    name: "deploy", actionClass: "DEPLOY", description: "deploys",
    body: () => ({ ok: true, output: "deployed" })
  }));
  registry.define(defineTool({
    name: "read", actionClass: "READ_ONLY", description: "reads",
    body: () => ({ ok: true, output: "contents" })
  }));
  if (guards !== "budget") registry.guard("runtime-firewall", runtimeFirewallGuard(workspace));
  if (guards !== "firewall") registry.guard("budgets", budgetGuard(workspace));
  return new ToolPipeline({ registry, workspace });
}

const call = (name: string) => ({
  name, agentId: AGENT, arguments: { target: "production" }, requestedMode: "EXECUTE" as const
});

describe("the runtime firewall as a tool guard", () => {
  it("blocks every call in a workspace with no signed policy", async () => {
    // ADR-0011's deny-by-default reaching the execution path, which is what it
    // was changed for. If this ever reads "allowed", the firewall went inert
    // again in exactly the deployments that configured nothing.
    await withWorkspace(async (workspace) => {
      const outcome = await pipelineWith(workspace, "firewall").execute(call("read"));
      expect(outcome.ok).toBe(false);
      expect(outcome.denied?.guardLabel).toBe("runtime-firewall");
      expect(outcome.denied?.reason).toContain("missing-policy");
    });
  });

  it("lets calls through once a policy is signed", async () => {
    await withWorkspace(async (workspace) => {
      writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
      const outcome = await pipelineWith(workspace, "firewall").execute(call("read"));
      expect(outcome.ok, "a configured firewall must not be a wall").toBe(true);
      expect(outcome.output).toBe("contents");
    });
  });
});

describe("budgets as a tool guard", () => {
  it("denies the next execute at the limit, on the class that ran out", async () => {
    await withWorkspace(async (workspace) => {
      writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
      const pipeline = pipelineWith(workspace, "both");

      // Default DEPLOY limit is 3.
      spendDeployBudget(workspace, 3);
      expect((await pipeline.execute(call("deploy"))).ok, "the next call would exceed the limit").toBe(false);

      spendDeployBudget(workspace, 1);
      const denied = await pipeline.execute(call("deploy"));
      expect(denied.ok, "past the limit").toBe(false);
      expect(denied.denied?.guardLabel).toBe("budgets");
      expect(denied.denied?.reason).toContain("DEPLOY");

      // A different class is untouched: the guard freezes what ran out, not
      // everything.
      expect((await pipeline.execute(call("read"))).ok).toBe(true);
    });
  });

  it("never denies a SIMULATE call for budget", async () => {
    // Simulation does not spend, and budgetUsageSnapshot only counts EXECUTE.
    // A guard that denied it would disagree with the meter it reads.
    await withWorkspace(async (workspace) => {
      writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
      spendDeployBudget(workspace, 50);
      const outcome = await pipelineWith(workspace, "both").execute({
        ...call("deploy"), requestedMode: "SIMULATE"
      });
      expect(outcome.ok).toBe(true);
    });
  });

  it("denies EVERY class when the budgets config cannot be verified", async () => {
    // Deliberately wider than evaluateBudgetStatus's own class list. That list
    // names what the consequence model freezes; an unverifiable signature is
    // tampering, and "we cannot tell what the limits are" is not a reason to
    // permit reads either.
    await withWorkspace(async (workspace) => {
      writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
      unlinkSync(join(workspace, ".amc", "budgets.yaml.sig"));
      const pipeline = pipelineWith(workspace, "budget");

      const read = await pipeline.execute(call("read"));
      expect(read.ok, "READ_ONLY is not exempt from an untrustworthy config").toBe(false);
      expect(read.denied?.reason).toContain("not verifiable");
      expect((await pipeline.execute(call("deploy"))).ok).toBe(false);
    });
  });
});

describe("guards compose without either one weakening the other", () => {
  it("denies when either engine denies, and names which", async () => {
    await withWorkspace(async (workspace) => {
      // Firewall unconfigured (denies) AND budget fine.
      const both = pipelineWith(workspace, "both");
      const firewallDenied = await both.execute(call("read"));
      expect(firewallDenied.denied?.guardLabel).toBe("runtime-firewall");

      // Firewall configured (allows) AND budget exhausted.
      writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
      spendDeployBudget(workspace, 10);
      const budgetDenied = await both.execute(call("deploy"));
      expect(budgetDenied.denied?.guardLabel).toBe("budgets");
    });
  });
});

/**
 * HL-06: the write-content guard. Driven with execution objects and a snapshot, as the guard pass hands them over;
 * the native pipeline (toolEvidenceRecording) and ToolHub (governedCallParity) cases live beside those planes' tests.
 * Fake keys only, in documented shapes: AWS's published example key and a GitHub token of x's.
 */
describe("HL-06 the write-content guard", () => {
  const AWS = "AKIAIOSFODNN7EXAMPLE";
  const GITHUB = `ghp_${"x".repeat(36)}`;
  const snapshot = (contentGuard: boolean, signatureValid = true): VerifiedToolsConfigSnapshot => ({
    signatureValid, signatureExists: true, reason: signatureValid ? null : "tampered", digestSha256: "0".repeat(64),
    config: toolsConfigSchema.parse({ tools: { version: 3, allowedTools: [], ...(contentGuard ? { contentGuard: { secrets: "refuse" } } : {}) } })
  });
  const on = writeContentGuard(() => snapshot(true));
  const off = writeContentGuard(() => snapshot(false));
  const exec = (name: string, args: Record<string, unknown>, mode: "EXECUTE" | "SIMULATE" = "EXECUTE", preApproval?: "EXECUTE" | "SIMULATE"): ToolExecution => ({
    token: "t", callId: "c", rootCallId: "c", parentToken: null, name, agentId: AGENT, workspace: "/w", actionClass: "WRITE_LOW",
    requestedMode: mode, effectiveMode: mode, arguments: args, ...(preApproval === undefined ? {} : { preApproval: { mode: preApproval } })
  });
  const patch = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
  const keyed = `const region = "eu";\nconst x = 1;\nconst key = "${AWS}";\n`;
  const ORDINARY = [
    'const owner = "dev@example.com";',
    'const host = "10.0.0.1";',
    'const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";',
    'password = "changeme"',
    'const shown = "[AMC_REDACTED:aws_key]";',
    'const header = "Authorization: Bearer test-token-123456";',
    'const db = "postgres://app:app@localhost/app";',
    'const apiKey = "api_key=0123456789abcdef0123";'
  ].join("\n");

  it("refuses fs.write content holding a key, naming the type and line and never the key", () => {
    const reason = on(exec("fs.write", { path: "a.ts", content: keyed }));
    expect(reason).toBe("The new content holds what looks like a secret (aws_key, line 3 of the content). Nothing was written. Keep secrets out of files; read them from the environment.");
    expect(off(exec("fs.write", { path: "a.ts", content: keyed }))).toBeUndefined();
  });

  it("names the first three findings and counts the rest", () => {
    const content = [AWS, GITHUB, AWS, GITHUB, AWS].join("\n");
    const reason = on(exec("fs.write", { path: "a.ts", content }))!;
    expect(reason).toContain("(aws_key, line 1 of the content; github_token, line 2 of the content; aws_key, line 3 of the content; and 2 more)");
    expect(reason).not.toContain(AWS);
    expect(reason).not.toContain(GITHUB);
  });

  it("does not refuse ordinary code: an email, an IP, a JWT-shaped string, a plain password, a placeholder, bearer and connection strings", () => {
    for (const [name, args] of [["fs.write", { path: "a.ts", content: ORDINARY }], ["fs.edit", { path: "a.ts", find: "x", replace: ORDINARY }],
      ["apply_patch", { patch: patch("*** Add File: a.ts", ...ORDINARY.split("\n").map(line => `+${line}`)) }]] as const) {
      expect(on(exec(name, args)), name).toBeUndefined();
    }
  });

  it("fs.edit: a key in replace or in an edits[].replace is refused; a key only in find is not", () => {
    expect(on(exec("fs.edit", { path: "a.ts", find: "x", replace: `a\n${AWS}` }))).toContain("(aws_key, line 2 of the replacement)");
    expect(on(exec("fs.edit", { path: "a.ts", edits: [{ find: "a", replace: "b" }, { find: "c", replace: GITHUB }] })))
      .toContain("(github_token, line 1 of edit 2)");
    expect(on(exec("fs.edit", { path: "a.ts", find: AWS, replace: "process.env.AWS_KEY" }))).toBeUndefined();
    expect(on(exec("fs.edit", { path: "a.ts", edits: [{ find: AWS, replace: "x" }] }))).toBeUndefined();
    expect(off(exec("fs.edit", { path: "a.ts", find: "x", replace: AWS }))).toBeUndefined();
  });

  it("apply_patch: a key on an added line is refused; on a context or removed line it is not", () => {
    expect(on(exec("apply_patch", { patch: patch("*** Add File: a.ts", "+one", `+${AWS}`) }))).toContain("(aws_key, line 2 of the added lines)");
    expect(on(exec("apply_patch", { patch: patch("*** Update File: a.ts", "@@", " keep", `+${AWS}`) }))).toContain("(aws_key, line 1 of the added lines)");
    expect(on(exec("apply_patch", { patch: patch("*** Update File: a.ts", "@@", ` ${AWS}`, "+const x = 1;") }))).toBeUndefined();
    expect(on(exec("apply_patch", { patch: patch("*** Update File: a.ts", "@@", `-${AWS}`, "+process.env.KEY") }))).toBeUndefined();
    expect(off(exec("apply_patch", { patch: patch("*** Add File: a.ts", `+${AWS}`) }))).toBeUndefined();
    expect(on(exec("apply_patch", { patch: "not a patch" })), "the body refuses a patch that does not parse").toBeUndefined();
  });

  it("modes: refuses EXECUTE and the early look before a person is asked; a plain SIMULATE keeps its preview", () => {
    const args = { path: "a.ts", content: AWS };
    expect(on(exec("fs.write", args, "EXECUTE"))).toContain("aws_key");
    expect(on(exec("fs.write", args, "SIMULATE", "EXECUTE"))).toContain("aws_key");
    expect(on(exec("fs.write", args, "SIMULATE"))).toBeUndefined();
    expect(on(exec("fs.write", args, "SIMULATE", "SIMULATE"))).toBeUndefined();
  });

  it("an unverified tools file: this guard says nothing (the allowlist guard refuses)", () => {
    expect(writeContentGuard(() => snapshot(true, false))(exec("fs.write", { path: "a.ts", content: AWS }))).toBeUndefined();
  });

  it("a detector that throws: the guard refuses in plain words and does not throw", () => {
    const broken = writeContentGuard(() => snapshot(true), () => { throw new Error("boom"); });
    expect(broken(exec("fs.write", { path: "a.ts", content: "x" }))).toBe("The new content could not be checked for secrets, so nothing was written.");
  });

  it("other tools are not touched: bash with a key in the command, fs.read", () => {
    expect(on(exec("bash", { command: `echo ${AWS} > key.txt` }))).toBeUndefined();
    expect(on(exec("fs.read", { path: AWS }))).toBeUndefined();
    expect(on(exec("fs.write", { path: "a.ts" })), "no content argument (hook control passes the path only)").toBeUndefined();
  });

  it("checks a 2,000,000-byte hostile patch in under a second, and still finds the key at its end", () => {
    // One unbroken added line of shapes that are slow for the full table (a dot-less eyJ run makes the jwt pattern
    // quadratic: 100,000 characters took over 4 s on this machine), then a line with a key.
    const head = "*** Begin Patch\n*** Add File: a.ts\n+", tail = `\n+${AWS}\n*** End Patch`;
    const runs = ["eyJ".repeat(200_000), "//a:".repeat(50_000), "\uFDFA".repeat(150_000), " \uFF41\uFF50\uFF49\uFF3F\uFF4B\uFF45\uFF59=".repeat(20_000)];
    const room = 2_000_000 - Buffer.byteLength(head + tail) - Buffer.byteLength(runs.join(""));
    const line = runs.join("") + "sk-".repeat(Math.floor(room / 3));
    const text = head + line + tail;
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2_000_000);
    expect(Buffer.byteLength(text)).toBeGreaterThan(1_990_000);
    const started = performance.now();
    const reason = on(exec("apply_patch", { patch: text }));
    const elapsed = performance.now() - started;
    console.log(`HL-06 write-content guard on a ${Buffer.byteLength(text)}-byte hostile patch: ${elapsed.toFixed(0)} ms`);
    expect(reason).toContain("aws_key, line 2 of the added lines");
    expect(elapsed).toBeLessThan(1_000);
  });

  // Round 2. The three tools carry new text in these shapes; each case runs on all three.
  const asWrite = (text: string): readonly [string, Record<string, unknown>][] => [
    ["fs.write", { path: "a.ts", content: text }],
    ["fs.edit", { path: "a.ts", find: "x", replace: text }],
    ["apply_patch", { patch: patch("*** Add File: a.ts", ...text.split("\n").map(line => `+${line}`)) }]];
  const NOT_CHECKED = "The new content could not be checked for secrets, so nothing was written.";

  it("text that cannot be read in its folded form is refused whole: padding plus a zero-width or fullwidth key, or padding alone", () => {
    const pad = `// ${"ﷺ".repeat(100_000)}`; // folds to 1.8 M characters, past the fold limit for this length
    const zeroWidth = `k = "AKIA​IOSFODNN7EXAMPLE";`;
    const fullwidth = `k = "${[...AWS].map(ch => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)).join("")}";`;
    for (const key of [zeroWidth, fullwidth]) {
      for (const [name, args] of asWrite(key)) expect(on(exec(name, args)), `${name} without padding`).toContain("aws_key, line 1 of");
      for (const [name, args] of asWrite(`${pad}\n${key}`)) expect(on(exec(name, args)), `${name} with padding`).toBe(NOT_CHECKED);
    }
    for (const [name, args] of asWrite(pad)) {
      expect(on(exec(name, args)), `${name}: padding alone is the price of failing closed`).toBe(NOT_CHECKED);
      expect(off(exec(name, args)), `${name}: guard off`).toBeUndefined();
    }
  });

  it("fs.write checks the text ToolHub's body writes, String(content): an array, a number; a toString that throws is not checked", () => {
    expect(on(exec("fs.write", { path: "a.ts", content: [`k = "${AWS}";`] }))).toContain("aws_key, line 1 of the content");
    expect(on(exec("fs.write", { path: "a.ts", content: 12345 }))).toBeUndefined();
    expect(on(exec("fs.write", { path: "a.ts", content: null }))).toBeUndefined();
    // Only here: ToolHub and the native pipeline both take arguments through JSON, where no value carries a function.
    const hostile = { toString: () => { throw new Error("no"); } };
    expect(on(exec("fs.write", { path: "a.ts", content: hostile }))).toBe(NOT_CHECKED);
    expect(off(exec("fs.write", { path: "a.ts", content: hostile })), "guard off: the value is not read").toBeUndefined();
  });

  it("fs.edit with both a top-level replace and edits[] checks both", () => {
    expect(on(exec("fs.edit", { path: "a.ts", find: "a", replace: "b", edits: [{ find: "c", replace: AWS }] }))).toContain("(aws_key, line 1 of edit 1)");
  });

  // Round 2b. Keys generated now, once for this file: no key text is in the repository.
  const H = ["-----BEGIN ", "PRIVATE KEY-----"].join(""), F = ["-----END ", "PRIVATE KEY-----"].join("");
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const ed25519 = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "sec1", format: "pem" }) as string;
  const openssh = [["-----BEGIN OPENSSH ", "PRIVATE KEY-----"].join(""),
    ...Buffer.concat([Buffer.from("openssh-key-v1\0"), randomBytes(180)]).toString("base64").match(/.{1,70}/g)!,
    ["-----END OPENSSH ", "PRIVATE KEY-----"].join("")].join("\n") + "\n";
  const rsaBody = rsa.trim().split("\n").slice(1, -1).join("");

  it("a PEM header alone, a PEM put together in code, or a header before a long lower-case path is not a key", () => {
    for (const ordinary of [`if (s.startsWith('${H}')) {}`,
      `const header = "${H}";\nconst pem = \`\${header}\\n\${body}\\n${F}\`;\n`,
      // no END line, so the rest of the content is the block: a long run of lower-case letters and "/" is not a body
      `const header = '${H}';\nconst dir = "/usr/local/share/amc/fixtures/pem/readers/private/keys/parse/structure";\n`]) {
      for (const [name, args] of asWrite(ordinary)) expect(on(exec(name, args)), `${name}: ${ordinary.slice(0, 40)}`).toBeUndefined();
    }
    for (const placeholder of [`token: ghp_${"x".repeat(36)}`, "const k = 'AIzaSyD-placeholder-keyxxxxxxxxxxxxxx';"]) {
      expect(on(exec("fs.write", { path: "a.ts", content: placeholder })), placeholder).toContain("line 1 of the content");
    }
  });

  it("a private key block is refused: multi-line PKCS#8, its CRLF form, its JSON-escaped one-line form, EC and OpenSSH", () => {
    for (const block of [rsa, rsa.replace(/\n/g, "\r\n"), `const k = ${JSON.stringify(rsa)};\n`, ec, openssh]) {
      for (const [name, args] of asWrite(block)) {
        const reason = on(exec(name, args));
        expect(reason, `${name}: ${block.slice(0, 30)}`).toContain("private_key, line 1 of");
        expect(reason).not.toContain(rsaBody.slice(0, 40));
      }
    }
  });

  it("an Ed25519 key, whose body is one 64-character line, is refused", () => {
    expect(ed25519.trim().split("\n")[1]).toHaveLength(64);
    for (const [name, args] of asWrite(ed25519)) expect(on(exec(name, args)), name).toContain("private_key, line 1 of");
  });

  it("ceiling: a header with no END line, then later an 88-character base64 line, is refused (a wrong refusal, kept)", () => {
    const content = `const header = '${H}';\nconst img =\n"${"iVBORw0KGgo".repeat(8)}";\n`;
    expect(on(exec("fs.write", { path: "a.ts", content }))).toContain("private_key, line 1 of the content");
  });

  it("ceiling: a key body cut into quoted pieces of 30 characters is not seen (a miss, kept)", () => {
    const content = `const k = "${H}\\n" +\n  ${rsaBody.match(/.{1,30}/g)!.map(piece => `"${piece}"`).join(" +\n  ")} +\n  "\\n${F}\\n";\n`;
    expect(on(exec("fs.write", { path: "a.ts", content }))).toBeUndefined();
  });

  it("a block whose folded reading cannot be built counts as a key, though the whole content folds", () => {
    // The whole text folds within its limit; the region alone (header to the end, mostly U+FDFA) does not.
    const content = `// ${" ".repeat(300_000)}\nconst header = '${H}';\n// ${"ﷺ".repeat(100_000)}\n`;
    expect(on(exec("fs.write", { path: "a.ts", content }))).toContain("private_key, line 2 of the content");
  });

  it("a 2,000,000-character block of 39-character runs after a header is checked in under a second and is not a key", () => {
    const text = `${H}\n${`${"Ab1".repeat(13)} `.repeat(Math.floor((2_000_000 - H.length - 1) / 40))}`;
    expect(text.length).toBeGreaterThan(1_999_000);
    const started = performance.now();
    const reason = on(exec("fs.write", { path: "a.ts", content: text }));
    const elapsed = performance.now() - started;
    console.log(`HL-06 write-content guard on a ${text.length}-character header and 39-character runs: ${elapsed.toFixed(0)} ms`);
    expect(reason).toBeUndefined();
    expect(elapsed).toBeLessThan(1_000);
  });
});

describe("HL-06 the write-content guard on a run_code program's sub-calls", () => {
  it("a program's fs.write holding a key is refused by write-content and writes nothing; the guard off, it lands", async () => {
    await withWorkspace(async (workspace) => {
      const run = async (contentGuard: boolean, file: string) => {
        const registry = new ToolRegistry();
        for (const tool of fsTools({ ledger: new ReadBeforeEditLedger() })) registry.define(tool);
        const config = toolsConfigSchema.parse({ tools: { version: 3, allowedTools: [], ...(contentGuard ? { contentGuard: { secrets: "refuse" } } : {}) } });
        registry.guard("write-content", writeContentGuard(() => ({ signatureValid: true, signatureExists: true, reason: null, digestSha256: "0".repeat(64), config })));
        let pipeline!: ToolPipeline;
        // The fixture asserts the confinement precondition, as tests/nativeFilesystemTouchContext.test.ts does.
        registerCodeTransport(registry, { pipeline: () => pipeline, confined: () => true, limits: { wallMs: 4_000, maxResultBytes: 20_000, maxToolCalls: 4 } });
        pipeline = new ToolPipeline({ registry, workspace, mode: "code" });
        const source = `return await tools["fs.write"]({ path: "${file}", content: "k = 'AKIA" + "IOSFODNN7EXAMPLE';\\n" });`;
        const outcome = await pipeline.execute({ name: RUN_CODE_TOOL, agentId: AGENT, requestedMode: "EXECUTE", arguments: { source } });
        return { outcome, landed: existsSync(join(workspace, file)) };
      };
      const refused = await run(true, "keyed.ts");
      expect(refused.landed).toBe(false);
      expect(refused.outcome.output).toContain("guard denied: The new content holds what looks like a secret (aws_key, line 1 of the content)");
      const control = await run(false, "plain.ts");
      expect(control.landed, control.outcome.output).toBe(true);
    });
  });
});
