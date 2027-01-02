import { expect, test, vi } from "vitest";
import { limitInDollars, pricedOlderWay, roomInFolder } from "../../src/budgets/answerRoom.js";
import { aboutCost, lastStepTokens, priorUse, requestsOf } from "../../src/budgets/aboutUsage.js";
import { assertChatMonth, assertMonth, assertMonthHas, chatMonthStop, monthLine, monthPercent, monthStop, personMonth, withMonth } from "../../src/studio/personMonth.js";
import { picturesUsd } from "../../src/studio/monthPictures.js";
import type { EvidenceEvent } from "../../src/types.js";
import { sha256Hex } from "../../src/utils/hash.js";

const budget = vi.hoisted(() => ({ load: vi.fn(), limit: vi.fn(), report: vi.fn(), project: vi.fn(), step: vi.fn(), scan: vi.fn(), rows: vi.fn() }));
vi.mock("../../src/attachments/nativeImageInput.js", () => ({ PDF_MEDIA_TYPE: "application/pdf" }));
vi.mock("../../src/auth/authApi.js", () => ({ usersConfigPath: () => "no-accounts", listVerifiedUsers: () => ({ users: [] }) }));
vi.mock("../../src/auth/firstPerson.js", () => ({ firstPerson: () => null }));
vi.mock("../../src/leases/regulatedProfile.js", () => ({ regulatedLeaseProfile: () => ({ regulated: false }) }));
vi.mock("../../src/budgets/budgets.js", () => ({ budgetForAgent: (config: unknown) => config, loadVerifiedBudgetsConfig: budget.load }));
vi.mock("../../src/budgets/displayEvents.js", () => ({ readDisplayEvents: budget.rows }));
vi.mock("../../src/budgets/nativeBudgetUsage.js", () => ({ budgetMeta: (row: EvidenceEvent) => JSON.parse(row.meta_json) }));
vi.mock("../../src/budgets/nativeCostProjection.js", () => ({ estimateNativeUsage: () => ({ estimatedCostUsd: 1 }), projectNativeCost: budget.project, sentRequests: (rows: unknown) => rows }));
vi.mock("../../src/observability/usageReport.js", () => ({ foldUsageReport: budget.report }));
vi.mock("../../src/session/eventPayload.js", () => ({ readEventPayload: (_w: string, row: unknown) => row }));
vi.mock("../../src/session/requestHeaderMeta.js", () => ({ parseRequestHeaderMeta: JSON.parse }));
vi.mock("../../src/session/sessionTypes.js", () => ({ extractEnvelope: JSON.parse }));
vi.mock("../../src/session/sessionTokenCounts.js", () => ({ stepUsage: budget.step, sessionTokenCounts: () => ({ turns: [{ measuredSteps: 0, steps: 1, tokens: {} }] }) }));
vi.mock("../../src/settings/chat/limits.js", () => ({ knowsPrice: ({ model }: { model: string }) => model === "known" }));
vi.mock("../../src/settings/settingsStore.js", () => ({ settingsFrom: () => ({ source: () => "default" }), settingsOf: () => ({ get: budget.limit }) }));
vi.mock("../../src/studio/nativeTaskDescriptors.js", () => ({ NativeTaskDescriptors: class { scan = budget.scan; } }));

const person = "3f0c2a52-6d1f-4c0a-9a53-0f3c5f1d2b77", principalId = "session:LOCAL_USER:" + person;
const row = (id: string, type: string, meta: object, text = "") => ({
  id, event_type: type, meta_json: JSON.stringify(meta), status: "ok", bytes: Buffer.from(text), payload_sha256: sha256Hex(text)
}) as unknown as EvidenceEvent;
test("current model prices narrow token room and only an older-only price keeps the old route", () => {
  const price = { providerId: "openai", model: "old", maxOutputTokens: 500, expiresAt: "2099-01-01" };
  budget.load.mockReturnValue({ daily: { maxCostUsd: 1 }, perMinute: { maxLlmTokens: 4000 }, nativeUsdBounds: [
    price, { ...price, model: "both" }, { ...price, providerId: "openai-responses", model: "both" },
    { ...price, providerId: "openai-responses", expiresAt: "2000-01-01" }
  ] });
  expect(limitInDollars("w", "a")).toBe(true);
  expect(pricedOlderWay("w", "a")).toEqual(["old"]);
  expect(roomInFolder("w", "a", { model: "old", provider: "openai" }, 800)).toBe(500);
  expect(roomInFolder("w", "a", { model: "old", provider: "other" }, 800)).toBe(1000);
  budget.load.mockImplementation(() => { throw new Error("unverified"); });
  expect(roomInFolder("w", "a", { model: "old", provider: "openai" }, 800)).toBe(Infinity);
  expect(pricedOlderWay("w", "a")).toEqual([]);
});

test("picture charges replace estimates, retain possible charges and exclude other people", () => {
  const picture = (id: string, facts: object) => ({ ...row(id, "audit", {}, JSON.stringify({ by: principalId, ...facts })), session_id: "ops-picture_intended-" + id, ts: 10 });
  const rows = [picture("a", { estimatedUsd: 1 }), picture("b", { intendedEventId: "a", usd: 0.5 }), picture("c", { estimatedUsd: 2 }),
    picture("d", { intendedEventId: "c", reason: "NO_ANSWER" }), picture("e", { estimatedUsd: 3 }), picture("f", { intendedEventId: "e", reason: "REFUSED" }),
    picture("g", { by: "bootstrap-admin", usd: 4 })];
  expect(picturesUsd("w", rows, person, 10)).toBe(2.5);
  expect(picturesUsd("w", rows, person, 11)).toBe(0);
  expect(() => picturesUsd("w", [{ ...rows[0]!, payload_sha256: "wrong" }], person, 10)).toThrow(/picture/);
});

test("unreported steps count each prompt once, use reported cache tokens and exclude unsent failures", () => {
  const at = { turn: 1, step: 1 }, end = row("end", "step/end", at);
  const header = row("h", "request/header", { ...at, systemPromptEventId: "p", sourceEventIds: ["p", "gone"], toolSchemaEventId: null });
  const input = [header, row("p", "user/message", {}, "1234567"), row("out", "assistant/message", {}, "1234")];
  const rows = [...input, row("r", "request/response", { headerEventId: "h", blocks: [{ eventId: "out" }] }), end];
  budget.step.mockReturnValue(null);
  expect(lastStepTokens("w", rows, false)).toBeNull();
  expect(lastStepTokens("w", rows, true)).toEqual({ tokens: 5, about: true });
  expect(priorUse("w", { about: true }, rows)).toMatchObject({ priorTokens: 5, priorAbout: true });
  const failed = [...input, row("f", "request/failure", { headerEventId: "h", dispatchAttempted: false }), end];
  expect(lastStepTokens("w", failed, true)?.tokens).toBe(0);
  const usage = { reported: true, inputTokens: 5, outputTokens: 1, cacheReadTokens: 7, cacheWriteTokens: 1 };
  expect(lastStepTokens("w", [...input, row("r", "request/response", { headerEventId: "h", usage }), end], true)?.tokens).toBe(14);
  budget.step.mockReturnValue({ inputTokens: 3, outputTokens: 2, cacheWrite: 5 });
  expect(lastStepTokens("w", rows, true)).toEqual({ tokens: 10 });
  const cost = { status: "partial", requests: [{ attributedCostUsd: null, headerEventId: "h" }, { attributedCostUsd: null, headerEventId: null }] };
  expect(aboutCost("w", requestsOf(rows), cost as unknown as Parameters<typeof aboutCost>[2])).toMatchObject({ estimatedRequests: 1, unknownRequests: 1, attributedSubtotalUsd: 1 });
});

test("the monthly stop includes this chat and its helpers, respects a lower stop and refuses unreadable costs", () => {
  const ai = { provider: "openai", model: "known" } as const, chat = { ...ai, principalId, sessionId: "s" };
  budget.rows.mockReturnValue([{ ...row("a", "agent_delegation_started", { childSessionId: "helper" }), session_id: "s" }]);
  budget.scan.mockReturnValue([chat]);
  budget.limit.mockReturnValue(10);
  const cost = (usd: number) => ({ attributedSubtotalUsd: usd, status: "complete", requests: [] });
  budget.report.mockReturnValue({ buckets: [{ key: "s", cost: cost(1) }, { key: "helper", cost: cost(2) }] });
  budget.project.mockReturnValue(cost(1));
  expect(monthPercent("w", person)).toBe(30);
  expect(monthLine("w", person)).toContain("3.00 of 10 dollars used");
  expect(monthStop("w", person, ai, null)).toBe(7);
  expect(chatMonthStop("w", chat)).toBe(8);
  expect(withMonth(["max-cost-usd:2"], 8)).toContain("max-cost-usd:2");
  expect(() => assertMonthHas("w", person, ai.provider, 8)).toThrow(/800 cents/);
  budget.limit.mockReturnValue(3);
  expect(() => assertChatMonth("w", chat)).toThrow(/reached your limit/);
  budget.limit.mockReturnValue(1);
  expect(monthLine("w", person)).toContain("3.00 of 1 dollar used");
  expect(() => assertChatMonth("w", chat)).toThrow("You reached your limit of 1 dollar for");
  expect(() => assertMonth("w", person, "stub")).not.toThrow();
  budget.report.mockReturnValue({ buckets: [{ key: "s", cost: { status: "invalid" } }] });
  expect(personMonth("w", person)).toBeNull();
  expect(chatMonthStop("w", chat)).toBeNull();
  expect(() => assertMonth("w", person, "openai")).toThrow(/could not count/);
});

test("a month's search allowance counts this chat and its helper once each", () => {
  const ai = { provider: "openai", model: "known" } as const, chat = { ...ai, principalId, sessionId: "main" };
  const now = new Date(2026, 11, 15).getTime();
  const price = (session: string, usd: number, ts = now, token = "search") => ({
    ...row(session, "audit", { auditType: "NATIVE_WEB_SEARCH_COST", token, request: 1, usd }), session_id: session, ts
  });
  budget.scan.mockReturnValue([chat, { ...chat, principalId: "session:LOCAL_USER:9b2f4c1e-0a55-4d0e-8a77-2f6f6f0f9a10", sessionId: "another" }]);
  budget.limit.mockReturnValue(1);
  budget.report.mockReturnValue({ buckets: [] });
  budget.project.mockReturnValue({ attributedSubtotalUsd: 0, status: "complete", requests: [] });
  budget.rows.mockReturnValue([
    { ...row("delegate", "agent_delegation_started", { childSessionId: "helper" }), session_id: "main", ts: now },
    price("main", 0.012), price("helper", 0.011), price("another", 0.018),
    price("helper", 0.015, new Date(2026, 10, 20).getTime(), "earlier")
  ]);
  expect(personMonth("w", person, now)?.usd).toBeCloseTo(0.023, 6);
  expect(monthStop("w", person, ai, null, now)).toBeCloseTo(0.977, 6);
  expect(monthStop("w", person, ai, "main", now)).toBeCloseTo(0.989, 6);
  expect(() => assertMonthHas("w", person, ai.provider, 0.98, now)).toThrow("Less than 98 cents");
});
