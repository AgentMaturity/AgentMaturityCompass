import { describe, expect, it } from "vitest";
import { serviceOn } from "../src/kernel/approvalSeamRunner.js";

/** A composed tree that booted without the service a seam declares is refused by name, never read as undefined. */
describe("serviceOn", () => {
  it("returns the named service and refuses one the composition did not provide", () => {
    const seam = { request: () => undefined };
    expect(serviceOn({ "amc/approval": seam } as never, "amc/approval")).toBe(seam);
    expect(() => serviceOn({} as never, "amc/approval")).toThrow("composition did not provide amc/approval; the fiber booted but registered no service");
  });
});
