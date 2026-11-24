import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkExec } from "../src/enforce/execGuard.js";
import { defaultToolsConfig, type ToolDefinition } from "../src/toolhub/toolsSchema.js";
import { toolhubAllowlistGuard } from "../src/tools/guards/policyGuards.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";

type Verdict = "allow" | "approval" | "deny";
type Row = { command: string; exec: Verdict; native: Verdict; scoped: Verdict };
const severity = { allow: 0, approval: 1, deny: 2 };
const defaultPolicy = defaultToolsConfig();
const bash = defaultPolicy.tools.allowedTools.find(tool => tool.name === "bash")!;
const prefix = ["env", "xargs", "find", "timeout", "nice", "nohup", "ssh", "su", "python", "python3", "node",
  "perl", "ruby", "osascript", "php", "bash", "sh", "echo", "git status", "ls", "rm", "chmod"];
const exact = ["node -e '1'", "python3 -c '1'", "npm test"];
const workspace = "/virtual/hp16-shell-policy";

function nativeGuard(tool: ToolDefinition) {
  const config = { tools: { ...defaultPolicy.tools, version: 2 as const, allowedTools: [tool] } };
  return toolhubAllowlistGuard(workspace, undefined, undefined, undefined, () => ({
    config, signatureValid: true, signatureExists: true, digestSha256: "a".repeat(64), reason: null
  }));
}

const native = nativeGuard(bash);
const scoped = nativeGuard({ ...bash, allow: { ...bash.allow, commands: prefix, exactCommands: exact } });

function nativeVerdict(command: string, guard: typeof native): Verdict {
  const call: ToolExecution = {
    token: "corpus", callId: "corpus", rootCallId: "corpus", parentToken: null, agentId: "default", workspace,
    name: "bash", actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", arguments: { command }
  };
  if (guard(call) === undefined) return "allow";
  const authorization = { record: { authority: { approvals: [{ approvalRequestId: "corpus-call" }] } } } as ToolExecution["authorization"];
  return guard({ ...call, authorization }) === undefined ? "approval" : "deny";
}

function verdicts(command: string): Row {
  return { command, exec: checkExec(command).allowed ? "allow" : "deny", native: nativeVerdict(command, native),
    scoped: nativeVerdict(command, scoped) };
}

const fixturePath = new URL("./fixtures/hp16-bash-guard/c2-base-verdicts.json", import.meta.url);
const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as { generatedFrom: string; cases: Row[] };
const policies = ["exec", "native", "scoped"] as const;

describe("shell policy comparison against the C2 base", () => {
  it("includes every recorded command once and distinguishes binding-dependent native approvals", () => {
    expect(fixture.generatedFrom).toBe("ed9d075d64a9a9733984f48cd2a9822809537cfe");
    expect(fixture.cases).toHaveLength(447);
    expect(new Set(fixture.cases.map(row => row.command)).size).toBe(fixture.cases.length);
    expect(new Set(fixture.cases.map(row => row.native))).toEqual(new Set(["allow", "approval", "deny"]));
  });

  it("preserves every denial and every requirement for a bound approval, for each policy", () => {
    const widened = [];
    for (const base of fixture.cases) {
      const current = verdicts(base.command);
      for (const policy of policies) {
        if (severity[current[policy]] < severity[base[policy]]) {
          widened.push({ command: base.command, policy, before: base[policy], after: current[policy] });
        }
      }
    }
    expect(widened).toEqual([]);
  });
});
