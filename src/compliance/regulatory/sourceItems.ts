import sax from "sax";
import type { FeedFetch, RegulatoryFeed } from "../regulatoryAutomation.js";

const byteLimit = 1_048_576;
const itemLimit = 250;

// Count decoded transport bytes, even if the server omitted Content-Length or used compression.
export async function boundedFeedText(response: Awaited<ReturnType<FeedFetch>>): Promise<string> {
  const sizeError = () => new Error("Feed exceeds the 1 MiB size limit.");
  const reader = response.body?.getReader();
  if (!reader) {
    // The SDK also accepts small fixture clients with text() only.
    const text = await response.text();
    if (Buffer.byteLength(text) > byteLimit) throw sizeError();
    return text;
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > byteLimit) throw sizeError();
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function invalid(): never { throw new Error("Source document is incomplete or unsupported."); }
function plain(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/<[^<>]*>/g, " ").replace(/[<>\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
}
const months = "January February March April May June July August September October November December".split(" ");
function calendarDay(year: number, month: number, day: number): number | null {
  const stamp = Date.UTC(year, month - 1, day);
  const utc = new Date(stamp);
  return utc.getUTCFullYear() === year && utc.getUTCMonth() + 1 === month && utc.getUTCDate() === day ? stamp : null;
}

function date(value: unknown): number | null {
  if (typeof value !== "string" || value.length > 96) return null;
  const text = value.trim();
  // Validate the calendar day before Date.parse can normalize February 30 into March.
  const iso = /^(\d{4})-(\d\d)-(\d\d)(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-]\d\d:\d\d))?$/.exec(text);
  if (iso && calendarDay(+iso[1]!, +iso[2]!, +iso[3]!) === null) return null;
  if (!iso) {
    // FCA supplies a day and an unzoned clock. Keep the day printed by the publisher.
    const local = /^[A-Za-z]+, ([A-Za-z]+) (\d{1,2}), (\d{4}) - (?:[01]\d|2[0-3]):[0-5]\d$/.exec(text);
    if (local) return calendarDay(+local[3]!, months.indexOf(local[1]!) + 1, +local[2]!);
    const rss = /^(?:[A-Za-z]{3}, )?(\d{1,2}) ([A-Za-z]{3}) (\d{4}) (?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)? (?:GMT|UTC|[+-]\d{4})$/.exec(text);
    if (!rss || calendarDay(+rss[3]!, months.findIndex(m => m.startsWith(rss[2]!)) + 1, +rss[1]!) === null) return null;
  }
  const stamp = Date.parse(text);
  return Number.isFinite(stamp) ? stamp : null;
}

interface Item {
  title: string;
  description: string;
  published: number | null;
  effective: number | null;
  url: string;
}

function sourceLink(value: unknown, feed: RegulatoryFeed): string {
  if (typeof value !== "string" || value.length > 2048) return feed.url;
  try {
    const link = new URL(value);
    if (link.protocol === "https:" && !link.username && !link.password &&
        (feed.contract !== "live" || link.origin === new URL(feed.url).origin)) return link.href;
  } catch { /* link to the original feed */ }
  return feed.url;
}

function rssItems(text: string, feed: RegulatoryFeed): Item[] {
  // Only the RSS item fields used by the public feeds are eligible. Never resolve a DTD or hydrate embedded markup.
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) invalid();
  const options = { strictEntities: true, noscript: true, position: false };
  const parser = sax.parser(true, options);
  const path: string[] = [];
  const output: Item[] = [];
  let row: Map<string, string> | undefined;
  let roots = 0, channels = 0;
  parser.onerror = invalid;
  parser.ondoctype = invalid;
  parser.onsgmldeclaration = invalid;
  parser.onopentag = ({ name }) => {
    path.push(name);
    if (path.length > 32 || (path.length === 1 && (name !== "rss" || ++roots !== 1))) invalid();
    if (path.length === 2 && name === "channel" && ++channels !== 1) invalid();
    if (name === "item") {
      if (row || output.length >= itemLimit || (path.join("/") !== "rss/channel/item" &&
          (feed.contract === "live" || path.join("/") !== "rss/item"))) invalid();
      row = new Map();
    } else if (row && path.at(-2) === "item" && ["title", "description", "link", "pubDate"].includes(name)) {
      if (row.has(name)) invalid();
      row.set(name, "");
    }
  };
  parser.ontext = parser.oncdata = value => {
    if (!row) return;
    const key = path[path.indexOf("item") + 1];
    if (key && row.has(key)) row.set(key, row.get(key)! + value);
  };
  parser.onclosetag = name => {
    if (path.pop() !== name) invalid();
    if (name !== "item" || !row) return;
    const title = plain(row.get("title"));
    if (!title) invalid();
    output.push({ title, description: plain(row.get("description")), published: date(row.get("pubDate")),
      effective: null, url: sourceLink(row.get("link"), feed) });
    row = undefined;
  };
  parser.write(text).close();
  if (path.length || !output.length || (feed.contract === "live" && channels !== 1)) invalid();
  return output;
}

export function sourceItems(text: string, feed: RegulatoryFeed): Item[] {
  if (feed.type === "rss") return rssItems(text, feed);
  const data = JSON.parse(text);
  const rows = feed.contract === "live" ? data?.results : Array.isArray(data) ? data : data?.items ?? data?.results ?? [data];
  if (!Array.isArray(rows) || !rows.length || rows.length > itemLimit) invalid();
  return rows.map(row => {
    const title = plain(row?.title ?? row?.name);
    if (!title) invalid();
    return { title, description: plain(row.description ?? row.summary ?? row.abstract),
      published: date(row.publishedDate ?? row.publication_date), effective: date(row.effectiveDate ?? row.effective_on),
      url: sourceLink(row.url ?? row.html_url, feed) };
  });
}
