import { describe, expect, it } from "vitest";
import { signatureRequirementText } from "../../src/console/assets/approvalSign.js";

describe("approval signature requirements", () => {
  it("shows the API's built-in and organisation meaning labels and IDs", () => {
    expect(signatureRequirementText({ meanings: [
      { id: "approval", label: "Approval" },
      { id: "org:qa-release", label: "Release review" }
    ] })).toBe("This request needs a signature with one of these meanings: Approval (approval), Release review (org:qa-release).");
  });

  it("distinguishes an optional signature from a requirement without readable meanings", () => {
    expect(signatureRequirementText(null)).toBe("This request does not require a signature; signing records one anyway.");
    expect(signatureRequirementText({ meanings: [null, {}] })).toBe("This request needs a signature.");
  });
});
