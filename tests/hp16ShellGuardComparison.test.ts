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

function verdicts(command: string, scope = scoped): Row {
  return { command, exec: checkExec(command).allowed ? "allow" : "deny", native: nativeVerdict(command, native),
    scoped: nativeVerdict(command, scope) };
}

const fixturePath = new URL("./fixtures/hp16-bash-guard/c2-base-verdicts.json", import.meta.url);
const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as { generatedFrom: string; cases: Row[] };
const policies = ["exec", "native", "scoped"] as const;
type CorpusRow = Row & { kind: "ordinary" | "review" };
type Corpus = { generatedFrom: string; prefix: string[]; cases: CorpusRow[] };
const c6Path = new URL("./fixtures/hp16-bash-guard/c6-base-verdicts.json", import.meta.url);
const c6 = JSON.parse(readFileSync(c6Path, "utf8")) as Corpus & { updatedHistoricalRows: Row[] };
const filterPath = new URL("./fixtures/hp16-bash-guard/c6-filter-base-verdicts.json", import.meta.url);
const filters = JSON.parse(readFileSync(filterPath, "utf8")) as Corpus;
const wrapperPath = new URL("./fixtures/hp16-bash-guard/c6-wrapper-base-verdicts.json", import.meta.url);
const wrappers = JSON.parse(readFileSync(wrapperPath, "utf8")) as Corpus;
const attackPath = new URL("./fixtures/hp16-bash-guard/c6-attack-base-verdicts.json", import.meta.url);
const attacks = JSON.parse(readFileSync(attackPath, "utf8")) as Corpus;
const gitPackagePath = new URL("./fixtures/hp16-bash-guard/c6-review3-base-verdicts.json", import.meta.url);
const gitPackage = JSON.parse(readFileSync(gitPackagePath, "utf8")) as Corpus;
const allowListPath = new URL("./fixtures/hp16-bash-guard/c6-review4-base-verdicts.json", import.meta.url);
const allowList = JSON.parse(readFileSync(allowListPath, "utf8")) as Corpus;
const valuesPath = new URL("./fixtures/hp16-bash-guard/c6-review5-base-verdicts.json", import.meta.url);
const values = JSON.parse(readFileSync(valuesPath, "utf8")) as Corpus;

describe("shell policy comparison against the C2 base", () => {
  it("includes every recorded command once and distinguishes binding-dependent native approvals", () => {
    expect(fixture.generatedFrom).toBe("ed9d075d64a9a9733984f48cd2a9822809537cfe");
    expect(fixture.cases).toHaveLength(447);
    expect(new Set(fixture.cases.map(row => row.command)).size).toBe(fixture.cases.length);
    expect(new Set(fixture.cases.map(row => row.native))).toEqual(new Set(["allow", "approval", "deny"]));
  });

  it("preserves every denial and every requirement for a bound approval, for each policy", () => {
    const widened = [];
    const startingVerdicts = new Map(c6.updatedHistoricalRows.map(row => [row.command, row]));
    for (const historical of fixture.cases) {
      const base = startingVerdicts.get(historical.command) ?? historical;
      const current = verdicts(base.command);
      for (const policy of policies) {
        if (severity[current[policy]] < Math.max(severity[base[policy]], severity[historical[policy]])) {
          widened.push({ command: base.command, policy, before: base[policy], after: current[policy] });
        }
      }
    }
    expect(widened).toEqual([]);
  });
});

describe("shell policy comparison against the C6 base", () => {
  it("pins the source revision, historical changes and unique new inputs", () => {
    expect(c6.generatedFrom).toBe("fa8e5bc5e85555b82591e2f500f4393cab4547a9");
    const original = new Set(fixture.cases.map(row => row.command));
    const updates = c6.updatedHistoricalRows.map(row => row.command);
    expect(updates).toHaveLength(127);
    expect(new Set(updates).size).toBe(updates.length);
    expect(updates.filter(command => !original.has(command))).toEqual([]);
    expect(c6.cases.filter(row => row.kind === "ordinary")).toHaveLength(212);
    expect(c6.cases.filter(row => row.kind === "review")).toHaveLength(407);
    expect(new Set([...original, ...c6.cases.map(row => row.command)]).size).toBe(1066);
  });

  it("pins the filter extension to the pre-C6 build and keeps each added case unique", () => {
    expect(filters.generatedFrom).toBe(c6.generatedFrom);
    const ordinary = filters.cases.filter(row => row.kind === "ordinary");
    expect(ordinary).toHaveLength(131);
    expect(ordinary.every(row => policies.every(policy => row[policy] === "allow"))).toBe(true);
    expect(filters.cases.filter(row => row.kind === "review")).toHaveLength(187);
    expect(wrappers.generatedFrom).toBe(c6.generatedFrom);
    expect(wrappers.cases).toHaveLength(253);
    expect(wrappers.cases.every(row => row.kind === "review")).toBe(true);
    expect(attacks.generatedFrom).toBe(c6.generatedFrom);
    expect(attacks.cases.filter(row => row.kind === "ordinary")).toHaveLength(11);
    expect(attacks.cases.filter(row => row.kind === "review")).toHaveLength(243);
    expect(gitPackage.generatedFrom).toBe(c6.generatedFrom);
    expect(gitPackage.cases.filter(row => row.kind === "ordinary" && row.command.startsWith("git "))).toHaveLength(65);
    expect(gitPackage.cases.filter(row => row.kind === "ordinary")).toHaveLength(76);
    expect(gitPackage.cases.filter(row => row.kind === "review")).toHaveLength(118);
    expect(allowList.generatedFrom).toBe(c6.generatedFrom);
    expect(allowList.cases.filter(row => row.kind === "ordinary" && row.command.startsWith("git "))).toHaveLength(118);
    expect(allowList.cases.filter(row => row.kind === "ordinary")).toHaveLength(128);
    expect(allowList.cases.filter(row => row.kind === "review")).toHaveLength(117);
    const combined = [...fixture.cases, ...c6.cases, ...filters.cases, ...wrappers.cases, ...attacks.cases, ...gitPackage.cases,
      ...allowList.cases, ...values.cases];
    expect(values.generatedFrom).toBe(c6.generatedFrom);
    expect(values.cases.filter(row => row.kind === "ordinary")).toHaveLength(17);
    expect(values.cases.filter(row => row.kind === "review")).toHaveLength(32);
    expect(new Set(combined.map(row => row.command)).size).toBe(2379);
  });

  it.each([["interpreter", c6], ["filter", filters], ["wrapped filter", wrappers], ["hostile filter", attacks],
    ["git, package and variable", gitPackage], ["git, package and variable allow-list", allowList],
    ["option value", values]] as const)(
    "keeps every ordinary verdict and requires review or denial for the %s controls", (_name, corpus) => {
      const guard = nativeGuard({ ...bash, allow: { ...bash.allow, commands: corpus.prefix } });
      const differences: { command: string; policy: string; before: Verdict; after: Verdict }[] = [];
      for (const base of corpus.cases) {
        const current = verdicts(base.command, guard);
        for (const policy of policies) {
          const valid = base.kind === "ordinary" ? current[policy] === base[policy]
            : severity[current[policy]] >= severity[base[policy]]
              && (policy === "native" ? current.native !== "allow" : current[policy] === "deny");
          if (!valid) differences.push({ command: base.command, policy, before: base[policy], after: current[policy] });
        }
      }
      expect(differences).toEqual([]);
    });
});
