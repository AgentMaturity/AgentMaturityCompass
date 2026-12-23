import type { Page, Route } from "@playwright/test";

/** Made-up records and case files in the exact form of the real routes, for the tests of the Evidence pages. */
export interface FakeRecord {
  id: string; at: number; type: string; kind: string; sentence: string; who: string | null; agentId: string | null; agentName: string | null;
  strength: string; fingerprint: string; signed: boolean; subject: { page: string; id: string | null; agentId: string | null } | null; also: string[]; front: boolean;
}
/** Today at this time, or a time that has already been when the test runs just after midnight. */
export const todayAt = (hours: number, minutes: number): number => new Date().setHours(hours, minutes, 0, 0);
const print = (at: number): string => at.toString(16).padStart(4, "0").repeat(16);

export const record = (at: number, over: Partial<FakeRecord> = {}): FakeRecord => ({
  id: `ev_${at}`, at: todayAt(13, 52) - at * 60_000, type: "user/message", kind: "chat", sentence: "A person sent a message.", who: null, agentId: "billing",
  agentName: "Billing helper", strength: "seen", fingerprint: print(at), signed: true, subject: { page: "native-tasks", id: "task_1", agentId: "billing" }, also: [], front: false, ...over
});
export const DAY: FakeRecord[] = [
  record(0, { type: "APPROVAL_DECISION_RECORDED", kind: "decision", sentence: "Maya Chen said no.", who: "Maya Chen", strength: "said", front: true,
    subject: { page: "approvals", id: "req_1", agentId: "billing" } }),
  record(8, { type: "TOOL_CALL_DENIED", kind: "action", sentence: "AMC refused an action.", strength: "seen", front: true }),
  record(9), record(40, { type: "assistant/block", sentence: "AMC recorded part of an answer." }),
  record(71, { type: "FLEET_AGENT_FROZEN", kind: "change", sentence: "Maya Chen stopped an agent.", who: "Maya Chen", strength: "said", front: true, agentId: "claims", agentName: "Claims helper" }),
  record(130, { type: "ASSURANCE_RUN_COMPLETED", kind: "action", sentence: "An attack test ended.", strength: "made", front: true, agentId: "claims", agentName: "Claims helper" })
];
export const FILES = [["billing", 6], ["claims", 13], ["WORKSPACE", 22], ["triage", 34], ["billing", 60]].map(([scope, days], at) => ({
  file: `/work/.amc/audit/binders/exports/b${at}.amcaudit`, scopeType: scope === "WORKSPACE" ? "WORKSPACE" : "AGENT", scopeId: scope === "WORKSPACE" ? "workspace" : String(scope),
  binderId: `binder_${at}`, generatedTs: Date.now() - Number(days) * 86_400_000, sha256: print(at)
}));
const NAMES: Record<string, string> = { billing: "Billing helper", claims: "Claims helper", triage: "Triage helper" };

export interface Fake {
  records: FakeRecord[]; total: number; firstAt: number | null; elsewhere: boolean; files: typeof FILES;
  chain: Record<string, unknown> | null;
  /** Every address that the page asked for, with its question. */
  asked: string[];
  posts: { path: string; body: unknown }[];
  /** Answers one request in another way. */
  instead?: (path: string, url: URL, method: string) => { status: number; body: unknown } | "gone" | undefined;
  /** Milliseconds before every answer. */
  slow: number;
}
export const CHAIN = { checkedAt: Date.now(), ok: true, end: "fits", records: 1204, texts: "verified", keyPinned: true, problem: null };
export const fake = (over: Partial<Fake> = {}): Fake => ({ records: DAY, total: 1204, firstAt: todayAt(0, 0) - 86_400_000, elsewhere: false, files: FILES, chain: CHAIN,
  asked: [], posts: [], slow: 0, ...over });

export function detailOf(item: FakeRecord, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { record: item, facts: [{ name: "Who", value: "Maya Chen" }, { name: "Agent", value: "Billing helper" }, { name: "Decision", value: "DENY" }, { name: "Tool", value: "http.post" },
    { name: "Request", value: "req_1" }], before: { id: "ev_8", at: item.at - 480_000, sentence: "AMC refused an action.", strength: "seen" }, after: null, signed: true, signingKey: "ab".repeat(32),
  stored: { id: item.id, ts: item.at, event_type: item.type, payload_sha256: print(1), prev_event_hash: print(2), event_hash: item.fingerprint, writer_sig: "c2ln" }, text: "kept", ...over };
}

function records(url: URL, data: Fake): unknown {
  const [since, until, from] = ["since", "until", "cursor"].map((name) => Number(url.searchParams.get(name) ?? Number.NaN));
  const [kind, q, agent] = ["kind", "q", "agentId"].map((name) => url.searchParams.get(name));
  const fits = data.records.filter((item) => !(item.at < since!) && !(item.at > until!) && (!kind || item.kind === kind) && (!agent || item.agentId === agent)
    && (!q || `${item.sentence} ${item.agentName}`.toLowerCase().includes(q.toLowerCase())));
  const start = from || 0;
  const page = fits.slice(start, start + Number(url.searchParams.get("limit") ?? 50));
  return { ok: true, data: { total: data.total, firstAgentRecordAt: data.firstAt, searchedTo: page.at(-1)?.at ?? null, nextCursor: start + page.length < fits.length ? String(start + page.length) : null,
    elsewhere: data.elsewhere, chain: data.chain, records: page } };
}

function answer(path: string, url: URL, data: Fake): { status: number; body: unknown } | undefined {
  if (path === "/api/v1/evidence/records") return { status: 200, body: records(url, data) };
  const one = /^\/api\/v1\/evidence\/records\/([^/]+)(\/check)?$/.exec(path);
  const item = one && data.records.find(({ id }) => id === decodeURIComponent(one[1]!));
  if (one && !item) return { status: 404, body: { ok: false, error: "no such record in this workspace" } };
  if (one?.[2]) return { status: 200, body: { ok: true, data: { ok: true, checkedAt: Date.now(), seal: "fits", text: "fits", before: "fits", after: "last", keyPinned: true } } };
  if (item) return { status: 200, body: { ok: true, data: detailOf(item) } };
  if (path === "/audit/binders") return { status: 200, body: { exports: data.files, cache: { workspace: null, status: "OK" } } };
  if (path === "/agents") return { status: 200, body: { agents: Object.keys(NAMES).map((id) => ({ id, hasConfig: true, configSigned: true })) } };
  const agent = /^\/api\/v1\/fleet\/agents\/([^/]+)$/.exec(path);
  if (agent) return NAMES[agent[1]!] ? { status: 200, body: { ok: true, data: { agentName: NAMES[agent[1]!] } } } : { status: 404, body: { ok: false, error: "no such agent" } };
  return undefined;
}

/** Lets the page talk to `data` in place of a server. Everything else goes on to the stand-in. */
export async function speakFor(page: Page, data: Fake): Promise<void> {
  await page.route(({ pathname }) => /^\/(api\/v1|audit|agents|approvals)\b/.test(pathname), async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    data.asked.push(url.pathname + url.search);
    if (request.method() === "POST") data.posts.push({ path: url.pathname, body: request.postDataJSON() as unknown });
    if (data.slow) await new Promise((done) => setTimeout(done, data.slow));
    const given = data.instead?.(url.pathname, url, request.method()) ?? answer(url.pathname, url, data);
    if (given === "gone") return route.abort();
    if (!given) return route.fallback();
    return route.fulfill({ status: given.status, contentType: "application/json", body: JSON.stringify(given.body) });
  });
}
