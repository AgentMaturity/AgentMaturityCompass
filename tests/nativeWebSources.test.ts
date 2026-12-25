import { expect, test } from "vitest";
import { webRecord } from "../src/llm/web/webEvidence.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { words } from "../src/console/assets/look/words.js";

test("only bounded company URLs count, with cited pages first and a fingerprint over the displayed list", () => {
  const sources = Array.from({ length: 42 }, (_, index) => ({ page: { url: "https://example.org/" + index } }));
  const invalid = ["file:///etc/passwd", "javascript:alert(1)", "https://name:pass@example.org/", "https://example.org/" + "x".repeat(2000),
    "https://example.org/\u0000", "http://a\u202eb.test", "https://name@example.org"];
  const page = { ...sources.at(-1)!.page, title: "\u202e\n" + "🌍".repeat(201) };
  const web = webRecord("OpenAI", { limit: 3, sources: [...sources, ...invalid.map(url => ({ page: { url } })),
    { page, citation: { block: 0, start: 0, end: 2 } }], failed: false, searches: 1 }, 3);
  expect(web.pages).toHaveLength(40);
  expect(web.pages[0]).toMatchObject({ title: "🌍".repeat(200), url: page.url, cited: true });
  expect(web.more).toBe(2);
  expect(web.listSha256).toBe(sha256Hex(canonicalize({ pages: web.pages, more: 2 })));
  expect(web.label).toBe("Read on the web: 42 pages");
});

test("live and finished answers never embed third party content", () => {
  for (const live of [true, false]) {
    const text = String(words("![private](https://example.org/image) <img src=https://example.org/image> [source](https://example.org)", { live }));
    expect(text).not.toMatch(/<(?:img|iframe|script|object|embed|video|audio)\b/);
    expect(text).toContain('rel="noopener noreferrer"');
  }
});

test("Claude carries a pending search across a pause and stops at the limit or a credential echo", async () => {
  const { claudeSearch, frameBytes } = await import("../src/llm/web/claudeSearch.js");
  const blocks = [{ type: "server_tool_use", name: "web_search", id: "s", input: { query: "weather" } }];
  const run = async (attempt: 1 | 2, secret: string | null) => {
    const frames = [
      { type: "content_block_start", index: 0, content_block: { type: "web_search_tool_result", tool_use_id: "s", content: [] } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "pause_turn" }, usage: { server_tool_use: { web_search_requests: 0 } } },
      { type: "message_stop" }
    ];
    async function* body() { for (const event of frames) yield frameBytes(event); }
    const reply: import("../src/llm/web/claudeSearch.js").WebReply = { limit: 3, failed: false, sources: [] };
    for await (const _ of claudeSearch(body(), reply, { blocks, attempt, counted: 1, remaining: 2 }, secret)) { /* read the stream */ }
    return reply;
  };
  expect((await run(1, null)).continuation?.blocks).toHaveLength(2);
  expect((await run(2, null)).continuation).toBeUndefined();
  expect((await run(1, "server_tool_use")).continuation).toBeUndefined();
});

test("a search with no pages differs from a skipped search", () => {
  const reply = { limit: 3, failed: false, sources: [] };
  expect(webRecord("OpenAI", reply, 3).status).toBe("unused");
  expect(webRecord("OpenAI", { ...reply, searched: true }, 3)).toMatchObject({ status: "searched", searches: 3, estimated: true });
});
