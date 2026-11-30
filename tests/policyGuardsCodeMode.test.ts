import { describe, expect, it } from "vitest";
import { toolhubAllowlistGuard } from "../src/tools/guards/policyGuards.js";
import { RUN_CODE_TOOL } from "../src/tools/toolPipeline.js";

/**
 * The allowlist guard and the Code Mode transport: `run_code` is not a capability the allowlist names, but a native task
 * pinned to a reviewed tool policy still checks that pin on it, and an unverifiable policy is never an empty allowlist.
 */
const snapshot = (over: Record<string, unknown> = {}) => () => ({ signatureValid: true, config: { tools: { denyByDefault: true, allow: [] } }, digestSha256: "a".repeat(64), ...over }) as never;
const runCode = { name: RUN_CODE_TOOL, actionClass: "READ_ONLY", agentId: "agent", arguments: { code: "1" } } as never;

describe("toolhubAllowlistGuard on run_code", () => {
  it("passes run_code under the reviewed policy pin and refuses it under a different signed policy", () => {
    expect(toolhubAllowlistGuard("/nowhere", undefined, "a".repeat(64), undefined, snapshot())(runCode)).toBeUndefined();
    expect(toolhubAllowlistGuard("/nowhere", undefined, "b".repeat(64), undefined, snapshot())(runCode))
      .toBe("signed tool policy differs from the native task's reviewed digest");
  });

  it("refuses under an unverifiable policy, naming the reason or saying it is unknown", () => {
    expect(toolhubAllowlistGuard("/nowhere", undefined, "a".repeat(64), undefined, snapshot({ signatureValid: false, reason: "signature missing" }))(runCode))
      .toBe("tools config is not verifiable: signature missing");
    expect(toolhubAllowlistGuard("/nowhere", undefined, "a".repeat(64), undefined, snapshot({ config: null }))(runCode))
      .toBe("tools config is not verifiable: unknown reason");
  });
});
