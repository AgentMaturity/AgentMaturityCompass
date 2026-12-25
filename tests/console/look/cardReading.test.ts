import { afterEach, expect, test, vi } from "vitest";
import { apiGet } from "../../../src/console/assets/api.js";
import { cardOf, forgetCards, readCard } from "../../../src/console/assets/chat/surfaces/cards.js";

vi.mock("../../../src/console/assets/chat/bar.js", () => ({ field: () => document.getElementById("c-in"), write: vi.fn(), keepDraft: vi.fn() }));
vi.mock("../../../src/console/assets/chat/made.js", () => ({ shutMade: vi.fn() }));
vi.mock("../../../src/console/assets/chat/programView.js", () => ({ scope: vi.fn() }));
vi.mock("../../../src/console/assets/chat/slash.js", () => ({ leaveSlash: vi.fn() }));
vi.mock("../../../src/console/assets/look/boxes.js", () => ({ bookmark: () => vi.fn() }));
vi.mock("../../../src/console/assets/self/reads.js", () => ({ stillHere: vi.fn() }));
vi.mock("../../../src/console/assets/api.js", () => ({ apiGet: vi.fn() }));
afterEach(() => { forgetCards(); vi.resetAllMocks(); });
const card = { surface: "a4", agentId: "default", state: "look", brief: "One", says: "Owner's project", facts: [], steps: [], page: "./a4", at: null };

test("a card still on the way at sign-out stays out of the next session", async () => {
  vi.mocked(apiGet).mockResolvedValue({ data: { card } });
  const pending = readCard("a4");
  forgetCards();
  await pending;
  expect(cardOf("a4")).toBeUndefined();
});

test("Ask the AI attaches the counts while the person still sees the project", async () => {
  const { cardActs, forgetCard } = await import("../../../src/console/assets/chat/surfaces/card.js");
  const aside = { isConnected: true, setAttribute: vi.fn(), contains: () => false, addEventListener: vi.fn(), remove: vi.fn(), innerHTML: "" };
  const box = { focus: vi.fn(), setSelectionRange: vi.fn(), value: "explain", style: {} };
  vi.stubGlobal("document", { getElementById: () => box, querySelector: () => ({ after: vi.fn() }), createElement: () => aside });
  vi.stubGlobal("amcNarrow", () => ({ matches: false }));
  const draw = vi.fn(), api = { state: { files: [], open: "new" }, draw };
  vi.mocked(apiGet).mockImplementation(async (path: string) => ({ data: { card: path.includes("view=counts") ? { ...card, says: "1 in progress" } : card } }));
  try {
    cardActs.surface("a4", undefined, api);
    await vi.waitFor(() => expect(aside.innerHTML).toContain("Owner&#39;s project"));
    await cardActs["surface-ask"](undefined, undefined, api);
    expect(draw.mock.calls[0]![0].files[0].text).toContain("1 in progress");
    expect(cardOf("a4")).toEqual(card);
  } finally { forgetCard(); vi.unstubAllGlobals(); }
});
