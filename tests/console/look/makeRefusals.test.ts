import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";
import { A4_BOUND_ITEMS } from "../../../src/a4/a4Schema.js";
import { ACKNOWLEDGEABLE_ITEMS } from "../../../src/a4/a4Readiness.js";
import { errorHtml, nextMove } from "../../../src/console/assets/a4Start.js";
import { repairWords } from "../../../src/console/assets/a4Plain.js";

test("a refusal shows one repair per missing item, then any remaining code", () => {
  const detail = { reasonCodes: ["deployment.receipt", "monitoring.source", "GATE_PENDING"], items: [
    { id: "deployment.receipt", nextAction: { label: "Record <this> start." } }, { id: "monitoring.source", nextAction: null }
  ] };
  const output = errorHtml({ code: "A4_NOT_READY", status: 409, data: { detail }, message: "Not ready yet." });
  expect(output.match(/<br>/g)).toHaveLength(3);
  expect(output).toContain("Record &lt;this&gt; start.");
  expect(output).toContain("contact");
  expect(output).toContain("Wait for");
  expect(output).not.toContain("<this>");
});

test("new gate items and literal not-ready codes need words", () => {
  const read = (file: string) => readFileSync("src/a4/" + file, "utf8");
  const readiness = read("a4Readiness.ts");
  const allowed = readiness.split("function allowedFor(")[1]!.split("return [action,")[0]!;
  const requestItems = readiness.split("requestGate: [...blocked")[1]!.split("decide: [")[0]!;
  const codes = new Set([...Object.values(A4_BOUND_ITEMS).flat(), ...ACKNOWLEDGEABLE_ITEMS,
    ...Array.from(requestItems.matchAll(/"([a-z][a-z._]+)"/g), m => m[1]!)]);
  // These have their own HTTP error in assertAllowed, outside the not-ready response.
  const separate = new Set(["A4_STEP_ORDER", "ADMIN_TOKEN_REFUSED", "FREEZE_ACTIVE", "GATE_ROLE_NOT_ALLOWED", "IDENTITY_CHECK_LIMITED", "ON_HOLD", "PRINCIPAL_UNRESOLVED", "READ_ONLY_MODE"]);
  for (const [, id] of allowed.matchAll(/\["([A-Z][A-Z0-9_]+)"/g)) if (!separate.has(id!)) codes.add(id!);
  for (const [, id] of readiness.matchAll(/item\("([a-z._]+)"/g)) codes.add(id!);
  for (const [, id] of readiness.matchAll(/"(ASSURANCE_[A-Z_]+)"/g)) codes.add(id!);
  for (const file of readdirSync("src/a4", { recursive: true })) {
    if (typeof file !== "string" || !file.endsWith(".ts")) continue;
    for (const match of read(file).matchAll(/409, "A4_NOT_READY",[^;]*?reasonCodes: \[([^\]]*)\]/g)) {
      for (const literal of match[1]!.replace(/=== "[A-Z_]+"/g, "").matchAll(/"([A-Z][A-Z0-9_]+)(?::[^"]*)?"/g)) codes.add(literal[1]!);
    }
  }
  expect(codes.has("A4_DUPLICATE_DECISION")).toBe(true);
  expect(codes.has("monitoring.source")).toBe(true);
  expect(codes.has("toolset_ready")).toBe(true);
  expect(repairWords({ id: "ASSURANCE_NEW_REASON" })).toBeUndefined();
  expect([...codes].filter(id => !repairWords({ id }))).toEqual([]);
});

test("a required receipt cannot be replaced by an owner acknowledgement", () => {
  const item = { id: "deployment.receipt", status: "WAITING", acknowledged: null, mandatory: true, reasonCodes: [], nextAction: { label: "Record the test start." } };
  const allowed = { requestGate: { allowed: false, reasonCodes: [item.id] } };
  const view = { stage: "activate", project: { stage: "activate", step: "reviewed" }, allowed, readiness: { allowed, items: [item], gates: {} } };
  const move = nextMove(view as never);
  expect(move.now).not.toContain("acknowledges");
  expect(move.now).toContain("Record the test start.");
});
