import { expect, test, vi } from "vitest";
import { keptLine, keptView, keepSaid, sessionKeptToPlan, type Said } from "../../src/studio/keptToPlan.js";
import type { EvidenceEvent } from "../../src/types.js";

const data = vi.hoisted(() => ({ read: vi.fn(), rows: vi.fn(), project: vi.fn(), hand: vi.fn() }));
vi.mock("../../src/ledger/encryption/ledgerCipher.js", () => ({ evidenceWithOpenedMetadata: (_w: string, row: unknown) => row }));
vi.mock("../../src/acp/acpProjection.js", () => ({ projectSessionUpdates: data.project }));
vi.mock("../../src/session/eventPayload.js", () => ({ readEventPayload: (_w: string, row: unknown) => row }));
vi.mock("../../src/session/readNativeSessionEvents.js", () => ({ readNativeSessionEvents: data.read }));
vi.mock("../../src/session/sessionEventHistory.js", () => ({ loadSessionEventHistory: data.rows }));
vi.mock("../../src/session/sessionTypes.js", () => ({ extractEnvelope: JSON.parse }));
vi.mock("../../src/session/turnLifecycleMeta.js", () => ({ readTurnEndMeta: JSON.parse }));
vi.mock("../../src/tools/toolEvidence.js", () => ({ fileChangesOf: (body: unknown) => body }));
vi.mock("../../src/studio/handedOver.js", () => ({ handedIn: data.hand }));
const row = (turn: number, meta: object, files: string[] = []) => ({
  event_type: "audit", meta_json: JSON.stringify({ turn, ...meta }), status: "ok", bytes: Buffer.from(JSON.stringify(files.map(path => ({ path }))))
}) as unknown as EvidenceEvent;
const write = { auditType: "TOOL_CALL_ALLOWED", toolName: "fs.edit" };
test("the page distinguishes a file, a folder and a similar name, and only counts executed commands", () => {
  const said: Said = new Map(), before = row(1, write, ["before"]), work = row(2, write, ["src/app.ts", "lib/app.ts", "docs/index.md", "app.tsx"]);
  expect(keptView("w", [before], said)).toBeUndefined();
  for (const text of ["Do this plan:", "Change src/app.ts and docs/"]) keepSaid(said, { sessionUpdate: "user_message_chunk", content: { text } }, work);
  const command = { ...write, toolName: "bash" };
  const view = keptView("w", [before, work, row(2, command), row(2, { ...command, effectiveMode: "SIMULATE" })], said);
  expect(view).toMatchObject({ before: ["before"], named: ["docs/index.md", "src/app.ts"], outside: ["app.tsx", "lib/app.ts"], commands: 1 });
  expect(view?.line).toContain("2 of 4");
  expect(keptView("w", [before, { ...work, status: "gone" } as EvidenceEvent], said)?.line).toContain("compares nothing");
});

test("the session command only compares a plan after a verified handover", () => {
  data.read.mockReturnValueOnce([]).mockReturnValue([{}]);
  expect(sessionKeptToPlan("w", "s")).toBeUndefined();
  const plan = row(1, { auditType: "NATIVE_PLAN_MODE" });
  data.rows.mockReturnValue({ events: [plan, { ...row(1, { reason: "complete" }), event_type: "turn/end" }, row(2, write, ["app.ts"])] });
  data.project.mockImplementation((_w, _rows, _at, options) => {
    options.collectUpdate({ sessionUpdate: "agent_message_chunk", content: { text: "Edit app.ts" } }, plan);
    return { unsigned: false };
  });
  data.hand.mockReturnValue({ kind: "plan" });
  const result = sessionKeptToPlan("w", "s");
  expect(result?.named).toEqual(["app.ts"]);
  expect(keptLine(result!)).toBe("The changed file was in the plan.");
  data.project.mockReturnValue({ unsigned: true });
  expect(() => sessionKeptToPlan("w", "s")).toThrow(/could not check/);
});
