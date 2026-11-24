import { describe, expect, it, vi } from "vitest";
import { checkExec } from "../src/enforce/execGuard.js";
import { readShellCommand } from "../src/enforce/shellCommandJudge.js";
import { defaultToolsConfig, toolsConfigSchema } from "../src/toolhub/toolsSchema.js";
import { validateToolRequest } from "../src/toolhub/toolhubValidators.js";

vi.mock("../src/enforce/evidenceEmitter.js", () => ({ emitGuardEvent: vi.fn() }));

const tool = defaultToolsConfig().tools.allowedTools.find(entry => entry.name === "bash")!;
const validate = (command: string) => validateToolRequest({ workspace: "/fixture", tool, args: { command } });

describe("shell decisions at the public guard boundaries", () => {
  it.each(["rm -Rf ~", "env rm --recursive --force *", "sh -c 'rm -fr ~'"])(
    "preserves the unread expansion and enforces the signed deny for %s", command => {
      expect(readShellCommand(command).unread).toBeTruthy();
      expect(validate(command).reason).toContain("deny pattern");
    },
  );

  it("checks signed examples by the same deny rule as execution", () => {
    const rule = tool.deny!.argvRegexDenylist![0]!;
    const parsed = toolsConfigSchema.safeParse({ tools: { version: 2, allowedTools: [
      { ...tool, ruleExamples: [{ rule, match: ["rm -Rf ~"], not_match: ["echo ~"] }] },
    ] } });
    expect(parsed.success).toBe(true);
    expect(validate("echo ~").ok).toBe(true);
  });

  it.each([
    "source ./fixture; rm -fr fixture", "rm -fr fixture; source ./fixture",
    "sh -c 'source ./fixture; rm -fr fixture'",
    "find . -exec source ./fixture ';' -exec rm -fr fixture ';'",
    "source ./fixture; rm -fr ~",
  ])("keeps a known deny when another command needs review in %s", command => {
    expect(readShellCommand(command).plan.status).toBe("invalid");
    expect(validate(command).reason).toContain("deny pattern");
  });

  it("retains the exec guard's denied target through a shell wrapper", () => {
    expect(checkExec("env sh -c 'rm --recursive --force /fixture'").blockedPattern).toBe("rm -rf /");
  });

  it("refuses opaque code at the standalone check, which has no approval input", () => {
    expect(checkExec("node --eval '1'").allowed).toBe(false);
  });
});
