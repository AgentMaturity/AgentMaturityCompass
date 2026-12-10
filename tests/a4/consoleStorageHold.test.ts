import { expect, test, vi } from "vitest";
import { readA4StorageHold } from "../../src/console/assets/a4StorageHold.js";

const path = "/api/v1/a4/projects/a4p_1";
const hold = { status: 403, code: "AMC_RESIDENCY_EGRESS_BLOCKED", message: "Storage refused (storage_destination_missing) <unregistered>" };
const diagnostic = (url: string) => {
  if (url === path) return { name: "Project <name>", projectId: "a4p_1", agentId: "a4-agent", stage: "aspire", step: "asked", revisionNo: 2 };
  if (url === `${path}/readiness?stage=assemble`) return { stage: "assemble", status: "BLOCKED", items: [], claimBoundary: "Readiness is not an approval." };
  if (url === `${path}/verify`) return { boundary: "Only integrity is checked.", report: { integrity: { status: "fail", errors: ["Invalid record <row>"] } } };
  throw new Error(`Unexpected hold request: ${url}`);
};

test("the hold view only reads diagnostics and displays escaped results without mutation controls", async () => {
  const request = vi.fn(async (url: string) => diagnostic(url));
  const html = await readA4StorageHold(request, "a4p_1", "assemble", hold);
  expect(request.mock.calls).toEqual([[path], [`${path}/readiness?stage=assemble`], [`${path}/verify`]]);
  for (const text of ["storage_destination_missing", "&lt;unregistered&gt;", "Project &lt;name&gt;", "Version 2",
    "Readiness is not an approval.", "Only integrity is checked.", "Local integrity: <code>fail</code>", "Invalid record &lt;row&gt;",
    "Postgres mirror parity", "Unavailable during the storage hold", "Revision history", "disabled", ">Build</button>"]) {
    expect(html).toContain(text);
  }
  expect(html).not.toMatch(/data-a4-action|<form|<textarea/);
});

test.each([{ status: 403, code: "A4_ROLE_DENIED" }, { status: 500, code: hold.code }])("does not reinterpret %j as a storage hold", async (error) => {
  const request = vi.fn();
  await expect(readA4StorageHold(request, "a4p_1", null, error)).rejects.toBe(error);
  expect(request).not.toHaveBeenCalled();
});

test("propagates an actual diagnostic refusal instead of implying local integrity or access", async () => {
  const error = { ...hold, data: { detail: { mirrorParity: "unavailable" } } };
  const request = vi.fn(async () => { throw error; });
  await expect(readA4StorageHold(request, "a4p_1", "invalid", hold)).rejects.toBe(error);
  expect(request.mock.calls).toEqual([[path], [`${path}/readiness`], [`${path}/verify`]]);
});
