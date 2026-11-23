import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerToolsCommands } from "../src/cli-tools-commands.js";
import { loadVerifiedToolsConfigSnapshot, signToolsConfig, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig, toolsConfigSchema } from "../src/toolhub/toolsSchema.js";
import { initWorkspace } from "../src/workspace.js";
import { getSigningKey, signHexDigest } from "../src/crypto/keys.js";
import { sha256Hex } from "../src/utils/hash.js";

/**
 * HP-21: a tools.yaml rule may carry `match` / `not_match` examples. They are checked whenever the file is read, and a
 * file whose example disagrees with its rule is refused, naming the rule and the example. Files without examples read
 * exactly as before.
 */

const CURL = "(^|\\s)curl(\\s|$)";
function config(bash: Record<string, unknown>) {
  const base = defaultToolsConfig();
  return { tools: { ...base.tools, allowedTools: base.tools.allowedTools.map(tool => tool.name === "bash" ? { ...tool, ...bash } : tool) } };
}
function refusal(bash: Record<string, unknown>): string {
  const parsed = toolsConfigSchema.safeParse(config(bash));
  expect(parsed.success).toBe(false);
  return parsed.success ? "" : parsed.error.issues.map(issue => issue.message).join("\n");
}

describe("rule examples are checked when the policy is parsed", () => {
  it("reads a policy without examples exactly as before", () => {
    const plain = defaultToolsConfig();
    expect(toolsConfigSchema.parse(JSON.parse(JSON.stringify(plain)))).toEqual(plain);
  });

  it("accepts examples that agree with their rules", () => {
    const parsed = toolsConfigSchema.safeParse(config({
      allow: { commands: ["git status", "npm test"] },
      deny: { argvRegexDenylist: [CURL] },
      ruleExamples: [
        { rule: "git status", match: ["git status --short"], not_match: ["git push", "git status; git push"] },
        { rule: CURL, match: ["curl https://x", "c'url' x", "npm test && curl x"], not_match: ["curly", "echo curl-like"] }
      ]
    }));
    expect(parsed.success, parsed.success ? "" : parsed.error.message).toBe(true);
  });

  it("refuses a match example the deny pattern misses, naming both", () => {
    expect(refusal({ deny: { argvRegexDenylist: [CURL] }, ruleExamples: [{ rule: CURL, match: ["wget x"] }] }))
      .toBe(`tool bash: deny pattern "${CURL}" does not match its example "wget x"`);
  });

  it("refuses a not_match example the allowed command covers, naming both", () => {
    expect(refusal({ allow: { commands: ["git"] }, ruleExamples: [{ rule: "git", not_match: ["git push"] }] }))
      .toBe(`tool bash: allowed command "git" matches "git push", which its examples say it must not`);
  });

  it("refuses an example naming a rule the tool does not have, and an allowed command that is not one command", () => {
    expect(refusal({ ruleExamples: [{ rule: "npm test", match: ["npm test"] }] }))
      .toBe(`tool bash: rule example names "npm test", which is not in this tool's allow.commands or deny.argvRegexDenylist`);
    expect(refusal({ allow: { commands: ["npm test; rm -rf x"] } }))
      .toBe(`allowed command "npm test; rm -rf x" is not one plain command (no ;, |, &&, $, quotes left open or redirects)`);
    expect(refusal({ deny: { argvRegexDenylist: ["(["] }, ruleExamples: [{ rule: "([", match: ["x"] }] }))
      .toBe(`tool bash: deny pattern "([" is not a valid regular expression`);
  });

  it("keeps allow.commands to the native bash tool", () => {
    const parsed = toolsConfigSchema.safeParse({ tools: { version: 1, allowedTools: [{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { commands: ["git status"] } }] } });
    expect(parsed.success ? "" : parsed.error.issues[0]?.message).toBe("allow.commands applies only to the native bash tool");
  });
});

describe("a signed file whose example disagrees is refused where a person meets it", () => {
  const originalCwd = process.cwd();
  let workspace: string;
  beforeEach(() => {
    workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp21-")));
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  });
  afterEach(() => { process.chdir(originalCwd); process.exitCode = 0; rmSync(workspace, { recursive: true, force: true }); });

  function writeBash(bash: Record<string, unknown>): void {
    const current = YAML.parse(readFileSync(toolsConfigPath(workspace), "utf8")) as { tools: { allowedTools: Record<string, unknown>[] } };
    current.tools.allowedTools = current.tools.allowedTools.map(tool => tool.name === "bash" ? { ...tool, ...bash } : tool);
    writeFileSync(toolsConfigPath(workspace), YAML.stringify(current));
  }

  it("refuses at sign, and at load names the rule and example when the file was signed some other way", () => {
    writeBash({ deny: { argvRegexDenylist: [CURL] }, ruleExamples: [{ rule: CURL, match: ["wget x"] }] });
    expect(() => signToolsConfig(workspace)).toThrow("does not match its example");
    // An older build or a hand-made signature: the bytes verify, and the file is still refused when it is read.
    const bytes = readFileSync(toolsConfigPath(workspace));
    const digestSha256 = sha256Hex(bytes);
    writeFileSync(`${toolsConfigPath(workspace)}.sig`, JSON.stringify({ digestSha256, signature: signHexDigest(digestSha256, getSigningKey(workspace, "config-signature")),
      signedTs: Date.now(), signer: "auditor" }));
    const loaded = loadVerifiedToolsConfigSnapshot(workspace);
    expect(loaded.signatureValid).toBe(true);
    expect(loaded.config).toBeNull();
    expect(loaded.reason).toBe(`tools config schema invalid: tool bash: deny pattern "${CURL}" does not match its example "wget x"`);
  });

  it("amc tools sign says what disagrees", async () => {
    writeBash({ deny: { argvRegexDenylist: [CURL] }, ruleExamples: [{ rule: CURL, not_match: ["curl x"] }] });
    process.chdir(workspace);
    const errors: string[] = [];
    const original = console.error;
    console.error = (line: string) => { errors.push(line); };
    try {
      const program = new Command().exitOverride();
      registerToolsCommands(program);
      await program.parseAsync(["tools", "sign"], { from: "user" });
    } finally { console.error = original; }
    expect(errors.join("\n")).toBe(`Tool policy signing refused. The file disagrees with itself: tool bash: deny pattern "${CURL}" matches "curl x", which its examples say it must not. Review the existing .amc/tools.yaml grants and local signing access, then retry tools sign.`);
    expect(process.exitCode).toBe(1);
  });
});
