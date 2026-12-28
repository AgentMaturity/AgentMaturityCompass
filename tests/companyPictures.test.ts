import { beforeEach, expect, test, vi } from "vitest";
import { makePicture, pictureWish } from "../src/llm/companyPictures.js";
import { sha256Hex } from "../src/utils/hash.js";

const fake = vi.hoisted(() => ({ ask: vi.fn(), audit: vi.fn(), budget: vi.fn(), own: vi.fn(), mode: vi.fn(), ordinary: vi.fn() }));
vi.mock("../src/budgets/budgets.js", () => ({ evaluateBudgetStatus: fake.budget }));
vi.mock("../src/managed/managedFloor.js", () => ({ assertManagedDirectModel: vi.fn() }));
vi.mock("../src/managed/managedPolicy.js", () => ({ loadManagedState: vi.fn() }));
vi.mock("../src/mode/mode.js", () => ({ getMode: fake.mode }));
vi.mock("../src/ops/audit.js", () => ({ appendOpsAuditEvent: fake.audit }));
vi.mock("../src/studio/regulatedWorkspace.js", () => ({ ordinaryWorkspace: fake.ordinary }));
vi.mock("../src/studio/personMonth.js", () => ({ assertMonthHas: vi.fn() }));
vi.mock("../src/you/aboutYouPerson.js", () => ({ browserPerson: vi.fn() }));
vi.mock("../src/llm/companyKeys.js", () => ({ assertRulesHere: vi.fn(), notAllowed: () => null }));
vi.mock("../src/llm/companyRequest.js", () => ({ keyValue: (key: { value: string }) => key.value, askCompany: fake.ask, BrokenKeyError: class extends Error {} }));
vi.mock("../src/llm/workspaceAis.js", () => ({ ownPlace: fake.own, hostOf: () => "firm.example.org" }));

const wish = pictureWish.parse({ agentId: "agent", shape: "wide", quality: "fine", words: "private description" });
const make = (value = "fixture") => makePicture("project", "owner", { place: { own: false, baseUrl: "https://api.openai.com", keyName: "OPENAI_API_KEY" }, value }, wish);
beforeEach(() => {
  vi.clearAllMocks();
  fake.ordinary.mockReturnValue(true);
  fake.own.mockReturnValue(null);
  fake.budget.mockReturnValue({ budgetConfigValid: true, ok: true, nativeAdmissionPolicy: { costLimit: "disabled" } });
  fake.audit.mockImplementation(({ auditType }) => ({ eventId: auditType }));
});

test("the picture receipt links to the request and stores digests without the words", async () => {
  const bytes = Buffer.alloc(110);
  bytes.write("ffd8ff", "hex");
  const data = bytes.toString("base64");
  fake.ask.mockResolvedValue(Response.json({ data: [{ b64_json: data }], usage: { input_tokens: 100, output_tokens: 200 } }));
  expect(await make()).toEqual({ width: 1536, height: 1024, record: "PICTURE_MADE", sha256: sha256Hex(bytes), data, usd: 0.0065 });
  expect(fake.audit.mock.calls[0]?.[0]).toMatchObject({ auditType: "PICTURE_INTENDED", payload: { wordsSha256: sha256Hex(wish.words), estimatedUsd: 0.041 } });
  expect(fake.audit.mock.calls[1]?.[0].payload).toMatchObject({ intendedEventId: "PICTURE_INTENDED", pictureSha256: sha256Hex(bytes) });
  expect(JSON.stringify(fake.audit.mock.calls)).not.toContain(wish.words);
});

test("only a person in an eligible project with a valid key and a recorded intent can ask", async () => {
  fake.own.mockReturnValueOnce({});
  await expect(make()).rejects.toMatchObject({ code: "PICTURE_ADDRESS" });
  fake.mode.mockReturnValueOnce("agent");
  await expect(make()).rejects.toMatchObject({ code: "PICTURE_OWNER_ONLY" });
  fake.ordinary.mockReturnValueOnce(false);
  await expect(make()).rejects.toMatchObject({ code: "PICTURE_BLOCKED" });
  fake.budget.mockReturnValueOnce({ budgetConfigValid: false });
  await expect(make()).rejects.toMatchObject({ code: "PICTURE_LIMITS" });
  fake.budget.mockReturnValueOnce({ budgetConfigValid: true, nativeAdmissionPolicy: { costLimit: "enabled" } });
  await expect(make()).rejects.toThrow(/dollars/);
  await expect(make("")).rejects.toMatchObject({ code: "PICTURE_KEY" });
  fake.audit.mockImplementationOnce(() => { throw new Error(); });
  await expect(make()).rejects.toMatchObject({ code: "PICTURE_NO_RECORD" });
  expect(fake.ask).not.toHaveBeenCalled();
});

test.each([
  [400, "moderation_blocked", "PICTURE_WORDS"], [401, "", "PICTURE_KEY"], [403, "", "PICTURE_KEY"],
  [429, "insufficient_quota", "PICTURE_MONEY"], [429, "", "PICTURE_LATER"], [404, "", "PICTURE_GONE"],
  [500, "", "PICTURE_FAILED"], [200, "", "PICTURE_FAILED"]
] as const)("the picture refusal for %s %s is recorded", async (status, code, reason) => {
  fake.ask.mockResolvedValueOnce(Response.json({ error: { code } }, { status }));
  await expect(make()).rejects.toMatchObject({ code: reason });
  expect(fake.audit.mock.lastCall?.[0]).toMatchObject({ auditType: "PICTURE_NOT_MADE", payload: { reason } });
});
