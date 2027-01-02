/**
 * AMC opens a page that a person pasted into a chat, and gives its words back to that person (docs/STUDIO.md). They stand
 * beside the message, can be read there and taken out again, and go to the AI only with the message.
 *
 * The signed tool rules name the sites that an agent may open. A person may paste any address, so an owner switches this on for
 * the workspace first (`ais.pages` in `.amc/ais.yaml`), and a stop, the organisation and the rules of the agent count here too.
 * No AI can ask for a page this way. AMC runs no script, sends no key and no cookie, and never opens an address in the own network.
 */
import { isIP } from "node:net";
import { z } from "zod";
import { outputDigestFor } from "../dataflow/tokenVault.js";
import { digestField } from "../dataflow/tokenizer.js";
import { canonicalHost } from "../enforce/egressAllowlist.js";
import { readAis } from "../llm/workspaceAis.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { isEgressRefusal } from "../residency/checkEgress.js";
import { governedGet, isTextual, labelUntrusted, MovedRefusal, redactFetched, type GovernedResponse, type ResolveHost } from "../tools/builtin/nativeToolBreadth/governedFetch.js";
import { decodeEntities, renderHtml } from "../tools/builtin/nativeToolBreadth/htmlToMarkdown.js";
import { HARD_MAX_BYTES, NativeToolRefusal } from "../tools/builtin/nativeToolBreadth/originPolicy.js";
import { sha256Hex } from "../utils/hash.js";
import { siteAbove, siteName } from "../utils/siteName.js";
import { isSignedIn, webRefusal } from "./nativeWeb.js";
import { NativeTaskServiceError, type NativeTaskActor } from "./nativeTaskTypes.js";

const TOOL = "web_fetch", MOST_BYTES = 64_000, HOPS = 3, WAIT_MS = 20_000;
export const openPageSchema = z.strictObject({ address: z.string().min(1).max(4000), agentId: z.string().max(128).optional(), most: z.number().int().min(1000).max(MOST_BYTES).optional() });

export interface PageAccess {
  readonly available: boolean;
  readonly message: string;
  /** Nothing else is in the way: an owner can switch it on. */
  readonly askOwner?: true;
}
export function pageAccess(workspace: string, actor: NativeTaskActor): PageAccess {
  const no = (message: string): PageAccess => ({ available: false, message });
  if (!isSignedIn(actor)) return no("Sign in to an account before AMC opens a page.");
  let on: boolean;
  try { on = readAis(workspace).file.ais.pages; } catch (error) { return no((error as Error).message); }
  const refused = webRefusal(workspace, actor.agentId, TOOL);
  if (refused !== null) return no(refused);
  return on ? { available: true, message: "" } : { ...no("An owner has not allowed yet that AMC opens pages here."), askOwner: true };
}

export interface OpenedPage {
  readonly address: string;
  readonly host: string;
  readonly title: string;
  /** The words as the AI gets them, marked as the text of a stranger. */
  readonly text: string;
  /** Only the first part fits. */
  readonly cut: boolean;
  /** How many keys and passwords AMC took out. */
  readonly hidden: number;
}

const no = (code: string, status: number, words: string, detail?: Readonly<Record<string, string>>): NativeTaskServiceError =>
  new NativeTaskServiceError(code, status, words, detail);
const PASTE = "Open it in your browser and paste the words.";

/** An address on the open net, written by name and with the usual port. Anything else is refused before a name is looked up. */
function checkedPage(typed: string): URL {
  let url: URL;
  try { url = new URL(typed); } catch { throw no("PAGE_ADDRESS", 400, "This is not a whole address. Write it like https://example.org/page."); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw no("PAGE_ADDRESS", 400, "AMC opens only pages with http:// or https://.");
  if (url.username || url.password) throw no("PAGE_ADDRESS", 400, "This address holds a name or a password. AMC does not open it.");
  const host = canonicalHost(url.hostname);
  if (isIP(host) !== 0 || url.port !== "" || !/\.[a-z][a-z0-9-]*$/.test(host) || /\.(?:local|localhost|internal|lan|home|corp|arpa|test|invalid)$/.test(host))
    throw no("PAGE_INSIDE", 400, "AMC opens only pages on the open net, by their name. This address leads to one computer or into an own network.");
  url.hash = "";
  return url;
}

const siteOf = (url: URL): string => canonicalHost(url.hostname).replace(/^www\./, "");
/** The same site under a better address: from http to https, with or without www, or another path. Every step is checked anew. */
const sameSite = (from: URL, to: URL): boolean => siteOf(from) === siteOf(to) && to.port === "" && (to.protocol === "https:" || from.protocol === "http:");

type Asked = { readonly workspace: string; readonly actor: NativeTaskActor; readonly resolve?: ResolveHost };
async function fetchPage({ workspace, actor, resolve }: Asked, start: URL): Promise<GovernedResponse> {
  const signal = AbortSignal.timeout(WAIT_MS);
  let url = start;
  const closed = readAis(workspace).file.ais.search.never.map(site => siteName(site) ?? site);
  for (let hop = 0; ; hop++) {
    if (siteAbove(canonicalHost(url.hostname), closed) !== undefined) throw no("PAGE_REFUSED", 403, "An owner closed this site for AMC here.");
    try {
      return await governedGet({ tool: TOOL, url: url.href, workspace, agentId: actor.agentId, maxBytes: HARD_MAX_BYTES, signal, timeoutMs: WAIT_MS, ...(resolve ? { resolve } : {}),
        policy: { origins: new Set([url.origin]), hosts: [canonicalHost(url.hostname)], maxBytes: HARD_MAX_BYTES, policyDigestSha256: "" },
        recordEgress: ({ host, port, decision, reason }) => {
          appendOpsAuditEvent({ workspace, auditType: "PAGE_ASKED", subjectId: host, payload: { person: actor.principalId, agentId: actor.agentId, host, port, decision, reason } });
        } });
    } catch (error) {
      if (!(error instanceof MovedRefusal)) throw error;
      let to: URL;
      try { to = checkedPage(new URL(error.location, url).href); } catch { throw no("PAGE_MOVED", 422, `This page sends AMC on to an address that AMC does not open. ${PASTE}`); }
      if (!sameSite(url, to)) throw no("PAGE_MOVED", 422, `This page sends AMC on to ${to.host}.`, { to: to.href });
      if (hop === HOPS) throw no("PAGE_MOVED", 422, `This page sends AMC from one address to the next. ${PASTE}`);
      url = to;
    }
  }
}

/** Words for the person. What a site or another program said is never passed on. */
function inWords(error: unknown): NativeTaskServiceError {
  if (error instanceof NativeTaskServiceError) return error;
  if (isEgressRefusal(error)) return no("PAGE_REFUSED", 403, "The rules of this workspace do not let AMC open this site.");
  if (error instanceof NativeToolRefusal) {
    if (error.kind === "secret") return no("PAGE_ADDRESS", 400, "This address holds a key or a password. AMC does not open it.");
    if (error.kind === "size") return no("PAGE_SIZE", 422, "This page is too big for AMC.");
    if (error.kind === "unknown") return no("PAGE_UNKNOWN", 422, "AMC does not find this site. Look at the address again.");
    if (error.kind === "inside") return no("PAGE_INSIDE", 403, "This address leads into an own network. AMC does not open it.");
    if (error.kind === "way") return no("PAGE_WAY", 502, error.reason);
    return no("PAGE_REFUSED", 403, "AMC may not open this page here.");
  }
  const { name, code } = Object(error) as { readonly name?: unknown; readonly code?: unknown };
  if (name === "TimeoutError" || name === "AbortError") return no("PAGE_SLOW", 504, `The page did not answer in time. ${PASTE}`);
  if (typeof code === "string" && /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) return no("PAGE_CERTIFICATE", 502, "The certificate of this site does not check out, so AMC did not read the page.");
  return no("PAGE_FAILED", 502, `AMC could not reach this page. ${PASTE}`);
}

/** The letters that the page names. A name that nobody knows gives UTF-8. */
function wordsOf({ body, contentType }: GovernedResponse, html: boolean): string {
  const named = /charset\s*=\s*["']?([\w.:-]{1,40})/i;
  const label = (named.exec(contentType) ?? (html ? named.exec(body.subarray(0, 2048).toString("latin1")) : null))?.[1] ?? "utf-8";
  try { return new TextDecoder(label).decode(body); } catch { return new TextDecoder().decode(body); }
}
// eslint-disable-next-line no-control-regex -- these signs belong in no message
const plain = (text: string): string => Buffer.from(text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")).toString("utf8");
function cutTo(text: string, bytes: number): string {
  const all = Buffer.from(text, "utf8");
  return all.length <= bytes ? text : all.subarray(0, bytes).toString("utf8").replace(/\ufffd+$/, "");
}

/** The title stands near the beginning. Bounds on every part, so no page can make this search long. */
const titleOf = (body: string): string => /<title(?:\s[^<>]{0,200})?>([^<]{1,400})/i.exec(body.slice(0, 65_536))?.[1] ?? "";

const busy = new Set<string>(); // one page at a time for each person
export async function openPage(workspace: string, actor: NativeTaskActor, asked: z.output<typeof openPageSchema>, resolve?: ResolveHost): Promise<OpenedPage> {
  const access = pageAccess(workspace, actor);
  if (!access.available) throw no("PAGE_OFF", 403, access.message);
  const start = checkedPage(asked.address), who = actor.principalId;
  if (busy.has(who)) throw no("PAGE_BUSY", 409, "AMC still reads another page for you. Wait a moment.");
  busy.add(who);
  try {
    const got = await fetchPage({ workspace, actor, ...(resolve ? { resolve } : {}) }, start), url = new URL(got.url);
    const html = /^(?:text\/html|application\/xhtml\+xml)\b/i.test(got.contentType.trim());
    if (got.status < 200 || got.status > 299) throw no("PAGE_ANSWER", 422, `The page answered ${got.status}. ${PASTE}`);
    if (!html && !isTextual(got.contentType)) throw no("PAGE_KIND", 422, "AMC cannot read this kind of file from the net. Save it and add it as a file.");
    const body = wordsOf(got, html), rendered = html ? renderHtml(body, { format: "markdown", base: got.url }) : null;
    const { text: words, redactions } = redactFetched(plain(rendered?.text ?? body).trim());
    if (words === "") throw no("PAGE_EMPTY", 422, `This page shows its words only with scripts, and AMC runs none. ${PASTE}`);
    const room = (asked.most ?? MOST_BYTES) - 500, first = cutTo(words, room), cut = first !== words || rendered?.stoppedAt != null;
    const title = html ? redactFetched(plain(decodeEntities(titleOf(body))).replace(/\s+/g, " ").trim()).text.slice(0, 200) : "";
    const text = `${labelUntrusted(url.origin, first)}${cut ? "\n[amc: only the first part of the page stands here]" : ""}`;
    appendOpsAuditEvent({ workspace, auditType: "PAGE_OPENED", subjectId: url.host, payload: { person: who, agentId: actor.agentId, host: url.host, status: got.status, bytes: got.body.byteLength, cut, redactions,
      ...digestField("address", outputDigestFor(workspace, sha256Hex(url.href))), ...digestField("content", outputDigestFor(workspace, sha256Hex(got.body))), ...digestField("delivered", outputDigestFor(workspace, sha256Hex(text))) } });
    return { address: url.href, host: url.host, title, text, cut, hidden: Object.values(redactions).reduce((all, one) => all + one, 0) };
  } catch (error) { throw inWords(error); } finally { busy.delete(who); }
}
