import { describe, expect, it } from "vitest";
import { compareG23Inventory, scanSource } from "../scripts/g23-inventory-check.mjs";

describe("G23 effect inventory backstop", () => {
  it("finds aliased and computed native egress and async filesystem deletion", () => {
    const selected = scanSource("src/example.ts", `
      import { request as issue } from "node:https";
      import * as sys from "node:fs";
      const remove = sys.promises;
      const dispatch = issue;
      dispatch(url);
      await remove["unlink"](pathname);
      await import("@aws-sdk/client-s3" as string);
    `);
    expect(selected.map(({ kind, call }) => [kind, call])).toEqual([
      ["egress", "dispatch"],
      ["deletion", 'remove["unlink"]'],
      ["egress", "load remote client"],
    ]);
  });

  it("rejects unmanaged facts, stale rows, duplicate occurrences and unspecified handoff", () => {
    const path = "src/example.ts";
    const before = scanSource(path, "fetch(oldUrl);");
    const inventory = [{ ...before[0]!, status: "blocked-pending", targetPR: "R2a", reason: "Caller-owned endpoint." }];
    expect(compareG23Inventory("egress", before, inventory)).toEqual([]);
    expect(compareG23Inventory("egress", scanSource(path, "\nfetch(oldUrl);"), inventory)).toEqual([]);
    expect(compareG23Inventory("egress", scanSource(path, "fetch(newUrl);"), inventory)).toEqual([
      expect.stringContaining("stale egress row"), expect.stringContaining("unmanaged egress effect"),
    ]);
    expect(compareG23Inventory("egress", scanSource(path, "fetch(oldUrl); fetch(oldUrl);"), inventory)).toEqual([
      expect.stringContaining("unmanaged egress effect"),
    ]);
    expect(compareG23Inventory("egress", before, [{ ...inventory[0]!, targetPR: "" }, inventory[0]!])).toEqual([
      expect.stringContaining("missing or invalid target PR"), expect.stringContaining("duplicate egress row"),
    ]);
  });

  it("tracks destructive SQL and requires evidence for exemptions", () => {
    const effects = scanSource("src/example.ts", 'db.prepare("DELETE FROM evidence WHERE id = ?").run(id);');
    expect(compareG23Inventory("deletion", effects, [])).toEqual([expect.stringContaining("unmanaged deletion effect")]);
    expect(compareG23Inventory("deletion", effects, [{ ...effects[0]!, status: "non-data-exempt" }])).toEqual([
      expect.stringContaining("missing deletion review evidence"),
    ]);
  });
});
