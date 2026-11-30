import { describe, expect, it } from "vitest";
import { AMCNativeUnresponsiveError } from "../src/sdk/nativeAgentErrors.js";

/** The SDK's unresponsive-runtime error says which limit stopped the turn, in whole units, singular or plural. */
describe("AMCNativeUnresponsiveError", () => {
  it("names the work limit in seconds", () => {
    expect(new AMCNativeUnresponsiveError("work", 90_500).message)
      .toBe("The native turn used its 91-second work limit without finishing (time waiting on a person is not counted), so the client stopped the runtime.");
  });

  it("names the total person-wait limit in minutes, singular and plural", () => {
    expect(new AMCNativeUnresponsiveError("person-wait-limit", 60_000).message).toContain("waited on people for 1 minute in total");
    expect(new AMCNativeUnresponsiveError("person-wait-limit", 150_000).message).toContain("waited on people for 3 minutes in total");
  });

  it("names a missing wait notice in seconds, singular and plural", () => {
    const one = new AMCNativeUnresponsiveError("person-wait", 1_000);
    expect(one.message).toContain("(no notice for 1 second)");
    expect(new AMCNativeUnresponsiveError("person-wait", 30_000).message).toContain("(no notice for 30 seconds)");
    expect(one).toMatchObject({ name: "AMCNativeUnresponsiveError", during: "person-wait", limitMs: 1_000 });
  });
});
