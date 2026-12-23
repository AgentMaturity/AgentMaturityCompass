import { broken, count, object, type Json, type WebReply } from "./claudeSearch.js";
import { SEARCH_LIMIT } from "./webLimits.js";

/** Called only after the Responses decoder has matched item IDs, positions and streamed words to both snapshots. */
export function openaiSources(reply: WebReply, response: Json, done: ReadonlyMap<number, Json>): void {
  let block = 0, calls = 0;
  const usage = object(object(response.tool_usage ?? {}).web_search ?? {}).num_requests;
  if (usage !== undefined) {
    reply.searches = count(usage);
    if (reply.searches > SEARCH_LIMIT) return broken();
  }
  for (const [index, item] of (response.output as Json[]).entries()) {
    const snapshot = done.get(index);
    if (!snapshot) return broken();
    if (item.type === "web_search_call") {
      if (++calls > SEARCH_LIMIT || snapshot.status !== item.status) return broken();
      if (item.status !== "completed") { reply.failed = true; continue; }
      reply.searched = true;
      const action = object(item.action ?? snapshot.action ?? {});
      const sources = action.sources ?? object(snapshot.action ?? {}).sources ?? [];
      if (!Array.isArray(sources)) return broken();
      for (const source of sources) {
        const page = object(source);
        if (page.type === "url") reply.sources.push({ page });
      }
    }
    if (item.type !== "message") continue;
    for (const [partIndex, part] of (item.content as Json[]).entries()) {
      const length = Array.from(String(part.text)).length;
      const earlier = (snapshot.content as Json[])[partIndex];
      const annotations = part.annotations ?? earlier?.annotations ?? [];
      if (!Array.isArray(annotations)) return broken();
      for (const raw of annotations) {
        const page = object(raw);
        if (page.type !== "url_citation") return broken();
        const start = count(page.start_index), end = count(page.end_index);
        if (end <= start || end > length) return broken();
        reply.sources.push({ page, citation: { block, start, end } });
      }
      block++;
    }
  }
}
