import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { apiGet } from "../../../src/console/assets/api.js";
import { cardOf, forgetCards, readCard } from "../../../src/console/assets/chat/surfaces/cards.js";

import * as bar from "../../../src/console/assets/chat/bar.js";
import * as made from "../../../src/console/assets/chat/made.js";

beforeEach(() => {
  vi.spyOn(bar, "write").mockImplementation(() => {});
  vi.spyOn(bar, "keepDraft").mockImplementation(() => {});
  vi.spyOn(made, "shutMade").mockImplementation(() => {});
});
vi.mock("../../../src/console/assets/api.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../../src/console/assets/api.js")>(), apiGet: vi.fn()
}));
afterEach(() => { forgetCards(); vi.restoreAllMocks(); vi.resetAllMocks(); });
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

// TypeScript infers only the null default of the page script's optional AI.
const readForChat = readCard as (surface: string, forAi: boolean, chat: {
  helpers?: boolean; ai?: { provider: string; model: string } | null
}) => ReturnType<typeof readCard>;

test.each([true, false])("the page tells Enforce whether helpers are on in this chat (%s)", async helpers => {
  const enforce = { ...card, surface: "enforce", page: "./ai-rules" };
  vi.mocked(apiGet).mockResolvedValue({ data: { card: enforce } });
  expect(await readForChat("enforce", false, { helpers })).toEqual(enforce);
  expect(apiGet).toHaveBeenCalledWith("/api/v1/surfaces/enforce?agentId=default&helpers=" + (helpers ? "on" : "off"));
});

test("Shield names the AI of this chat only when the person asks for the card", async () => {
  const ai = { provider: "ollama", model: "letters:3" };
  vi.mocked(apiGet).mockResolvedValue({ data: { card: { ...card, surface: "shield" } } });
  await readForChat("shield", false, { ai });
  await readForChat("shield", true, { ai });
  expect(apiGet).toHaveBeenNthCalledWith(1, "/api/v1/surfaces/shield?agentId=default&ai=ollama%2Fletters%3A3");
  expect(apiGet).toHaveBeenNthCalledWith(2, "/api/v1/surfaces/shield?agentId=default&view=counts");
});
