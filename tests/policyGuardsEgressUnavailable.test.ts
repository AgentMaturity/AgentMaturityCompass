import { describe, expect, it, vi } from "vitest";

/**
 * Network egress under residency: a residency check that fails for any reason other than a residency refusal leaves
 * the call refused as "unavailable", never allowed. The residency module is stubbed to fail; the guard is real.
 */
vi.mock("../src/residency/checkEgress.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/residency/checkEgress.js")>()),
  checkEgress: () => { throw new Error("residency policy file could not be read"); }
}));
const { networkEgressGuard } = await import("../src/tools/guards/policyGuards.js");

describe("networkEgressGuard", () => {
  it("refuses a call whose residency check is unavailable", () => {
    const config = { tools: { version: 1, denyByDefault: true, allowedTools: [{ name: "http.get", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: ["example.test"] } }] } };
    const guard = networkEgressGuard("/nowhere", undefined, () => ({ signatureValid: true, config, digestSha256: "a".repeat(64) }) as never);
    expect(guard({ name: "http.get", actionClass: "NETWORK_EXTERNAL", agentId: "agent", arguments: { url: "https://api.example.test/x" } } as never))
      .toBe("residency egress check unavailable");
  });
});
