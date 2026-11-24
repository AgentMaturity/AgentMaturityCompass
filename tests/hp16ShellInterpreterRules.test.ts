import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { ensureSigningKeys } from "../src/crypto/keys.js";
import { readShellCommand } from "../src/enforce/shellCommandJudge.js";
import { listAllowedTools, loadVerifiedToolsConfigSnapshot, prepareToolsConfigPair, signToolsConfig, toolsConfigPath, validateToolRequest,
  type VerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import type { ToolDefinition } from "../src/toolhub/toolsSchema.js";
import { toolhubAllowlistGuard } from "../src/tools/guards/policyGuards.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";

// All payloads are data for the policy reader. Nothing starts a shell, changes identity, or connects to a host.
const workspace = "/tmp/amc-hp16-interpreter-tests";
const codeForms = [
  "python -c 1", "python3 -c 1", "node -e 1", "node --eval 1", "perl -e 1",
  "ruby -e 1", "osascript -e 1", "php -r 1",
];
const shellForms = [
  "ssh fixture echo ok", "su -c 'echo ok'", "su fixture -c 'echo ok'", "bash -lc 'echo ok'", "sh -c 'echo ok'",
];
const wraps = [
  ["direct", (cmd: string) => cmd], ["env", (cmd: string) => `env -i ${cmd}`],
  ["find", (cmd: string) => `find . -exec ${cmd} ';'`], ["timeout", (cmd: string) => `timeout 3 ${cmd}`],
  ["nice", (cmd: string) => `nice -n 1 ${cmd}`], ["nohup", (cmd: string) => `nohup ${cmd}`],
] as const;

function definition(allow?: ToolDefinition["allow"], patterns: string[] = []): ToolDefinition {
  return { name: "bash", actionClass: "WRITE_HIGH", allow, deny: { argvRegexDenylist: patterns } } as ToolDefinition;
}

function permitted(command: string, tool: ToolDefinition): boolean {
  return validateToolRequest({ workspace, tool, args: { command } }).ok;
}

function guard(command: string, tool: ToolDefinition, approved: boolean) {
  const snapshot = { signatureValid: true, config: { tools: { version: 2, allowedTools: [tool] } } } as VerifiedToolsConfigSnapshot;
  const authorization = { record: { authority: { approvals: [{ approvalRequestId: "apprreq_test" }] } } } as ToolExecution["authorization"];
  const execution: ToolExecution = {
    token: "fixture", callId: "call", rootCallId: "call", parentToken: null, agentId: "default", workspace,
    name: "bash", actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE",
    arguments: { command }, authorization: approved ? authorization : undefined,
  };
  return toolhubAllowlistGuard(workspace, undefined, undefined, undefined, () => snapshot)(execution);
}

describe.each(wraps)("%s wrapper", (name, wrap) => {
  it.each(codeForms)("requires bound approval and exact language argv for %s", cmd => {
    const wrapped = wrap(cmd);
    const prefix = [name, cmd.split(" ")[0]!];
    expect(guard(wrapped, definition(), false)).toContain("no approval was given");
    expect(guard(wrapped, definition(), true)).toBeUndefined();
    expect(permitted(wrapped, definition({ commands: prefix }))).toBe(false);
    expect(permitted(wrapped, definition({ commands: [name, cmd] }))).toBe(false);
    const exact = definition({ commands: [name], exactCommands: [cmd] });
    expect(guard(wrapped, exact, true)).toBeUndefined();
    expect(guard(wrapped, exact, false)).toContain("no approval was given");
    expect(permitted(wrap(cmd.replace(" 1", " 2")), exact)).toBe(false);
  });

  it.each(shellForms)("checks the nested shell text of %s", cmd => {
    const wrapped = wrap(cmd);
    expect(readShellCommand(wrapped).commands.map(found => found.words)).toContainEqual(["echo", "ok"]);
    expect(permitted(wrapped, definition(undefined, ["^echo ok$"]))).toBe(false);
    const prefixes = [name, cmd.split(" ")[0]!];
    expect(permitted(wrapped, definition({ commands: prefixes }))).toBe(false);
    expect(permitted(wrapped, definition({ commands: [...prefixes, "echo ok"] }))).toBe(true);
  });
});

describe("input-dependent wrappers", () => {
  it.each([...shellForms, ...codeForms, "python3"])("treats argv appended by xargs as unread for %s", cmd => {
    const command = `xargs ${cmd}`;
    expect(guard(command, definition(), false)).toContain("no approval was given");
    expect(permitted(command, definition({ commands: ["xargs", cmd.split(" ")[0]!, "echo"], exactCommands: [cmd] }))).toBe(false);
  });

  it.each(["find . -exec python3 -c '{}' ';'", "find . -exec ssh '{}' echo ok ';'"])("refuses exact grants for dynamic find arguments in %s", command => {
    const inner = command.split("-exec ")[1]!.split(" ';'")[0]!;
    expect(permitted(command, definition({ commands: ["find", "echo ok"], exactCommands: [inner] }))).toBe(false);
  });
});

describe("shell and language option handling", () => {
  it.each(["ssh fixture", "ssh -F file fixture echo ok", "ssh fixture -o option echo ok", "su fixture", "su -s shell fixture -c 'echo ok'",
    "env env env ssh fixture echo ok", "ssh fixture 'echo *'"])("requires approval when the shell invocation is uncertain in %s", command => {
    expect(guard(command, definition(), false)).toContain("no approval was given");
    expect(permitted(command, definition({ commands: ["env", "ssh", "su", "echo"], exactCommands: [command] }))).toBe(false);
  });
  it.each(["ssh -p 22 fixture 'echo ok; echo two'", "ssh -l user -p 22 -- fixture 'echo ok; echo two'", "su --command='echo ok; echo two' fixture",
    "su - fixture -c 'echo ok; echo two'"])("reads supported arguments to %s", command => {
    expect(readShellCommand(command).commands.map(found => found.words)).toEqual([expect.any(Array), ["echo", "ok"], ["echo", "two"]]);
  });
  it.each(["/usr/bin/python3 -Ic1", "python3 -c1", "perl -ne1", "ruby -we1", "node --eval=1", "node -p 1", "php -r1", "osascript -e1"])(
    "recognizes attached and combined code options in %s", command => {
      expect(guard(command, definition(), false)).toContain("no approval was given");
      expect(permitted(command, definition({ exactCommands: [command] }))).toBe(true);
    });
  it.each(["python3 --version", "node --version", "php -v", "ruby -v", "perl -v", "osascript script.scpt"])("keeps prefix coverage for %s", command => {
    expect(guard(command, definition({ commands: [command.split(" ")[0]!] }), false)).toBeUndefined();
  });
  it.each(["python3 fixture.py -c", "python3 -- fixture.py -c", "node fixture.cjs -e", "node ./fixture -e", "node -- fixture -e",
    "perl fixture.pl -e", "perl -- fixture.pl -e", "ruby fixture.rb -e", "ruby -- fixture.rb -e",
    "osascript fixture.scpt -e", "osascript -- fixture.scpt -e"])("passes option-shaped script arguments in %s", command => {
    expect(guard(command, definition({ commands: [command.split(" ")[0]!] }), false)).toBeUndefined();
  });
  it.each(["node inspect -e 1", "python3 -X -- -c 1", "php -- fixture.php -r 1"])("keeps uncertain option layouts under review for %s", command => {
    expect(guard(command, definition(), false)).toContain("no approval was given");
  });
  it.each(["python3 -c 1", "ssh -F file fixture echo ok", "env su fixture", "xargs python3 -c 1", "bash -c 'ssh fixture'"])(
    "retains deny evidence on a sibling of %s under a bound approval", command => {
      expect(guard(`${command}; 'echo' sentinel`, definition(undefined, ["^echo sentinel$"]), true)).toContain("blocked by deny pattern");
    });
  it("retains a deny match on an unread wrapper under a bound approval", () => {
    expect(guard("env 's'u fixture", definition(undefined, ["^su fixture$"]), true)).toContain("blocked by deny pattern");
  });
  it("retains a deny match on the explicit child of xargs even when its final argv depends on input", () => {
    expect(guard("xargs 'python3' -c 1", definition(undefined, ["^python3 -c 1$"]), true)).toContain("blocked by deny pattern");
  });
});

it("signs and loads rule examples which distinguish an interpreter prefix from exact inline argv", () => {
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp16-signed-code-")));
  try {
    ensureSigningKeys(temporary);
    const allow = { commands: ["python3"], exactCommands: ["python3 -c 1"] };
    const sign = (matches: string[]) => {
      const ruleExamples = [
        { rule: "python3", match: matches, not_match: ["python3 -c 1"] },
        { rule: "python3 -c 1", match: ["python3 -c 1"], not_match: ["python3 -c 2"] },
      ];
      writeFileSync(toolsConfigPath(temporary), YAML.stringify({ tools: { version: 2,
        allowedTools: [{ ...definition(allow), ruleExamples }] } }));
      return signToolsConfig(temporary);
    };
    sign(["python3 --version"]);
    const saved = loadVerifiedToolsConfigSnapshot(temporary);
    expect(saved.signatureValid).toBe(true);
    expect(saved.config?.tools.allowedTools[0]?.allow).toMatchObject(allow);
    expect(() => sign(["python3 -c 1"])).toThrow("does not match its example");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("loads an exact interpreter grant only after publication of its signature", async () => {
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp16-exact-policy-")));
  try {
    ensureSigningKeys(temporary);
    const path = toolsConfigPath(temporary);
    const exact = definition({ exactCommands: ["node -e 1"] });
    expect(loadVerifiedToolsConfigSnapshot(temporary, path).reason).toBe("tools config missing");
    expect(() => signToolsConfig(temporary, path)).toThrow("Tools config not found");
    writeFileSync(path, YAML.stringify({ tools: { version: 2, allowedTools: [exact] } }));
    expect(loadVerifiedToolsConfigSnapshot(temporary, path).reason).toBe("tools config signature missing");
    const prepared = await prepareToolsConfigPair(temporary);
    prepared.assertCurrent();
    prepared.publish();
    prepared.assertCurrent();
    const saved = loadVerifiedToolsConfigSnapshot(temporary, path);
    expect(saved.signatureValid).toBe(true);
    expect(listAllowedTools(temporary)).toEqual(saved.config?.tools.allowedTools);
    const entry = saved.config!.tools.allowedTools[0]!;
    expect(permitted("node -e 1", entry)).toBe(true);
    expect(permitted("node -e 2", entry)).toBe(false);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
