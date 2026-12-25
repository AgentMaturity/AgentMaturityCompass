/**
 * The Adapt card's residency hold line was only ever seen after the plan was active, where it still said "activating this
 * plan will hold ...". Before activation it now blocks opening the review. Once a plan is active and no
 * signed registry matches it (Studio's residencyHeld), it says the hold is on now. Both name the commands that end it.
 */
import { describe, expect, test } from "vitest";
import { registryHoldHtml } from "../../src/console/assets/a4Adapt.js";

const COMMANDS = ["amc residency profile --out .amc/residency/profile.yaml", "amc residency init --file &lt;registry.yaml&gt;", "amc residency status"];
const card = (project: Record<string, unknown>) => registryHoldHtml({ project, readiness: { items: [] } });

describe("the Adapt card's residency hold line", () => {
  test("before activation: the missing registry pauses the plan review", () => {
    const html = card({ destinationRegistry: "missing", residencyHeld: null });
    expect(html).toContain("Set up evidence storage before opening the plan review");
    expect(html).not.toContain("activating this plan will hold");
    expect(html).not.toContain("is holding");
    for (const command of COMMANDS) expect(html).toContain(command);
  });

  test("after activation: the active plan is holding every new session now, with the commands", () => {
    const html = card({ destinationRegistry: "missing", residencyHeld: "registry_missing" });
    expect(html).toContain("The workspace's active plan is holding every new session in it, for every agent (Build included)");
    expect(html).not.toContain("activating this plan will");
    for (const command of COMMANDS) expect(html).toContain(command);
    // A registry that verifies but does not match the active plan still holds.
    expect(card({ destinationRegistry: "verified", residencyHeld: "profile_unverifiable" })).toContain("is holding every new session");
    expect(card({ destinationRegistry: "verified", residencyHeld: null })).toBe("");
  });
});

describe("the Adapt permissions card's dropped-notes table (HL-05)", () => {
  const permissionsHtml = async (permissions: Record<string, unknown>): Promise<string> => {
    const { register } = await import("../../src/console/assets/a4Adapt.js");
    const { stageCards } = await import("../../src/console/assets/a4Cards.js");
    register();
    const card = stageCards("adapt").find((entry) => entry.id === "permissions")!;
    // The registry is plain JavaScript; a card renderer takes the Studio context and returns HTML.
    return (card.render as (ctx: unknown) => string)({ stageRevision: { spec: { understanding: { facts: { permissions: { station: "wealth", widenings: [], configs: [], error: null, ...permissions } } } } },
      readiness: { items: [] } });
  };

  test("an entry is HTML-escaped, and a cut list says how many it shows of how many", async () => {
    const html = await permissionsHtml({ notesDropped: ["tools <img src=x>: why", "tools b: why"], notesDroppedTotal: 70 });
    expect(html).toContain("tools &lt;img src=x&gt;: why");
    expect(html).not.toContain("<img");
    expect(html).toContain("showing 2 of 70");
    expect(await permissionsHtml({ notesDropped: ["tools b: why"] })).not.toContain("showing");
  });
});
