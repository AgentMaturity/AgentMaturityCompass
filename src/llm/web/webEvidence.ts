import { z } from "zod";
import { sha256Hex } from "../../utils/hash.js";
import { canonicalize } from "../../utils/json.js";
import { redactSecrets } from "../../shield/redaction/redactSecrets.js";
import { scrubCredential } from "../adapter/credentialGuard.js";
import type { SessionService } from "../../session/sessionService.js";
import type { EvidenceEvent } from "../../types.js";
import { MOST_SEARCHES, WEB_AUDIT, searchFee, type Continuation } from "./webLimits.js";
import type { WebReply } from "./claudeSearch.js";

const unsafe = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu;
export const clean = (value: string, secret: string | null): string =>
  redactSecrets(scrubCredential(value.replace(unsafe, ""), secret), () => "[hidden]").redacted;

export function address(value: unknown, secret: string | null): string | null {
  if (typeof value !== "string" || value.length > 2000 || !/^https?:\/\//i.test(value)
    || clean(value, secret) !== value || /[\s\\]/u.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password || !parsed.hostname || parsed.href.length > 2000) return null;
    return value;
  } catch { return null; }
}
const natural = z.number().int().nonnegative();
const citation = z.strictObject({ block: natural, start: natural, end: natural });
const page = z.strictObject({ url: z.string().refine(value => address(value, null) === value),
  title: z.string().refine(value => Array.from(value).length <= 200 && value.replace(unsafe, "") === value),
  cited: z.boolean(), citations: z.array(citation).max(256) });
const webSchema = z.strictObject({
  company: z.enum(["Anthropic", "OpenAI"]), searchCostUsd: z.number().min(0), searches: natural.max(MOST_SEARCHES), estimated: z.boolean(),
  pages: z.array(page).max(40), more: natural, listSha256: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(["searched", "unused", "failed", "partial"]), notice: z.string().max(300), label: z.string().max(100)
});
export type WebRecord = z.infer<typeof webSchema>;
const fingerprint = (pages: WebRecord["pages"], more: number): string => sha256Hex(canonicalize({ pages, more }));

/** Only typed results and citations enter the list. Never infer a source from answer text or shorten an address. */
export function webRecord(company: WebRecord["company"], reply: WebReply, limit: number, prior?: Continuation,
  secret: string | null = null): WebRecord {
  const seen = new Map<string, z.infer<typeof page>>();
  for (const { page: raw, citation: where } of reply.sources) {
    const url = address(raw.url, secret);
    if (!url) continue;
    const title = typeof raw.title === "string" ? Array.from(clean(raw.title, secret)).slice(0, 200).join("") : "";
    const item = seen.get(url) ?? { url, title, cited: false, citations: [] };
    if (where) {
      item.cited = true;
      if (title) item.title = title;
      if (item.citations.length < 256) item.citations.push(where);
    }
    seen.set(url, item);
  }
  const pages = [...seen.values()].sort((a, b) => Number(b.cited) - Number(a.cited)).slice(0, 40);
  const more = seen.size - pages.length;
  const searches = (prior?.counted ?? 0) + (reply.searches ?? limit);
  const estimated = reply.searches === undefined;
  const used = reply.searched || seen.size > 0 || (!estimated && searches > 0);
  const status = reply.paused || (reply.failed && seen.size) ? "partial" : reply.failed ? "failed" : used ? "searched" : "unused";
  const label = seen.size ? "Read on the web: " + seen.size + (seen.size === 1 ? " page" : " pages")
    : status === "searched" ? "The search returned no pages." : "Answer without the web";
  const notice = status === "failed" ? company + " could not search. Try again or choose Only this chat."
    : status === "unused" ? "AMC received no web sources for this answer."
    : status === "partial" ? company + " did not finish every search. Check the sources before using this answer."
    : company + " searched. AMC kept the list of pages, not their content.";
  return webSchema.parse({ company, searchCostUsd: searchFee(searches), searches, estimated, status, label, notice, pages, more, listSha256: fingerprint(pages, more) });
}

export function recordSearch(session: SessionService, headerEventId: string, provider: string, reply: WebReply, limit: number,
  prior: Continuation | undefined, secret: string | null): void {
  const web = webRecord(provider === "anthropic" ? "Anthropic" : "OpenAI", reply, limit, prior, secret);
  const meta = { auditType: WEB_AUDIT, headerEventId, counted: reply.searches ?? limit, web };
  session.recordProjectedEvidence({ eventType: "audit", payload: "", meta });
}

/** The verified outcome names the exact assistant blocks. An unrelated audit or a failed stream has no display authority. */
export function webAnswers(rows: readonly EvidenceEvent[]): Map<string, WebRecord> {
  const answers = new Map<string, WebRecord>(), pending = new Map<string, WebRecord>();
  for (const row of rows) {
    if (row.event_type === "audit" && row.meta_json.includes(WEB_AUDIT)) {
      const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      if (meta.auditType !== WEB_AUDIT || typeof meta.headerEventId !== "string") continue;
      const web = webSchema.parse(meta.web);
      if (web.listSha256 !== fingerprint(web.pages, web.more)) throw new Error("The list of web pages changed.");
      pending.set(meta.headerEventId, web);
    }
    if (row.event_type !== "request/response" || !pending.size) continue;
    const meta = JSON.parse(row.meta_json) as { headerEventId: string; blocks: { kind: string; status: string; eventId: string | null }[] };
    const web = pending.get(meta.headerEventId);
    if (!web) continue;
    const last = meta.blocks.filter(block => block.kind === "text" && block.status !== "dropped").at(-1)?.eventId;
    if (last) answers.set(last, web);
    pending.delete(meta.headerEventId);
  }
  return answers;
}
