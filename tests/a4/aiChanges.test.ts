import { expect, test } from "vitest";
import type { DestinationRecordV1 } from "../../src/residency/types.js";
import { aiChanges, aisSchema, pageList } from "../../src/residency/allowedAis.js";

test("a wider list includes a different place or any different part of the reason, even with removals", () => {
  const basis = { kind: "contract", reference: "Schedule B", reviewedBy: "Lee" };
  const ai = { provider: "openai", jurisdiction: "DE", basis };
  const other = { provider: "openai-responses", jurisdiction: "DE", basis };
  const before = aisSchema.parse([ai, other]);
  expect(aiChanges(before, before.slice().reverse())).toEqual({ added: [], changed: [], removed: [] });
  expect(aiChanges(before, [before[0]!])).toEqual({ added: [], changed: [], removed: ["openai-responses"] });
  for (const change of [{ jurisdiction: "FR" }, { basis: undefined }, { basis: { ...basis, kind: "decision" } },
    { basis: { ...basis, reference: "Schedule C" } }, { basis: { ...basis, reviewedBy: "Ali" } }]) {
    expect(aiChanges(before, aisSchema.parse([{ ...ai, ...change }, { provider: "ollama", jurisdiction: "US" }])))
      .toEqual({ added: ["ollama"], changed: ["openai"], removed: ["openai-responses"] });
  }
});

test("a new host counts as a change even when the place and reason stay the same", () => {
  const row = { provider: "openai", jurisdiction: "US", host: "first.example.org" } as const;
  expect(aiChanges([row], [{ ...row }]).changed).toEqual([]);
  expect(aiChanges([row], [{ ...row, host: "second.example.org" }]).changed).toEqual(["openai"]);
  expect(aisSchema.safeParse([row]).success).toBe(false);
});

test("the page recognises one exact host per group and leaves operator settings alone", () => {
  const row = { destinationId: "a4-ai-openai.openai-responses", match: { hosts: ["firm.example.org"] },
    channels: ["provider"], region: { jurisdiction: "US", code: "declared-by-owner" }, transferBasis: null } as const;
  const check = (...rows: DestinationRecordV1[]) => pageList({ schemaVersion: "amc.residency-destinations/v1",
    profile: { path: ".amc/residency/a4-" + "a".repeat(64) + ".json", storageUrl: "https://workspace.invalid/evidence" },
    destinations: [{ destinationId: "a4-local", match: { hosts: ["workspace.invalid"], pathPrefixes: ["/evidence"] },
      channels: ["storage"], region: { jurisdiction: "US", code: "local-sqlite" }, transferBasis: null }, ...rows],
    rules: [{ ruleId: "a4-local-only", controlId: "L0-DAT-04", appliesTo: { dataClasses: ["customer_financial"], jurisdictions: ["US"] },
      allowedJurisdictions: ["US"], acceptsTransferBasis: false }] });
  expect(check(row)).toBe(true);
  expect(check({ ...row, match: { hosts: ["api.openai.com"] } })).toBe(true);
  expect(check({ ...row, match: { hosts: ["*.example.org"] } })).toBe(false);
  expect(check({ ...row, match: { hosts: ["first.example.org", "second.example.org"] } })).toBe(false);
  expect(check({ ...row, match: { ...row.match, pathPrefixes: ["/v1"] } })).toBe(false);
  expect(check({ ...row, destinationId: "a4-ai-ollama" })).toBe(false);
  expect(check({ ...row, destinationId: "a4-ai-chatgpt" })).toBe(false);
  expect(check({ ...row, destinationId: "a4-ai-openai" },
    { ...row, destinationId: "a4-ai-openai-responses", match: { hosts: ["different.example.org"] } })).toBe(false);
  expect(check(row, { ...row, destinationId: "a4-ai-anthropic" })).toBe(false);
  expect(check({ ...row, region: { ...row.region, jurisdiction: "DE" } })).toBe(false);
});
