// What the pages of Evidence ask the server for, and how lists of records are put together.
import { apiGet, apiPost } from "../api.js";
import { midnight } from "./words.js";

const RECORDS = "/api/v1/evidence/records";
const PAGE = 50;

/** One page of the list of records. Empty filters are left out. */
export async function askRecords(filters) {
  const query = new URLSearchParams(Object.entries({ limit: PAGE, ...filters }).filter(([, value]) => value !== undefined && value !== null && value !== ""));
  return (await apiGet(`${RECORDS}?${query}`)).data;
}
/**
 * The newest records that fit, from the whole time that was asked for. The server reads a busy day in parts, and a part can be empty.
 * ponytail: at most 40 parts of 5,000 rows, then a person goes on by hand. Let the server go on by itself when days get longer.
 */
export async function askAll(filters) {
  let answer = await askRecords(filters), records = answer.records;
  for (let part = 1; answer.nextCursor && records.length < PAGE && part < 40; part++) {
    answer = await askRecords({ ...filters, cursor: answer.nextCursor });
    records = [...records, ...answer.records];
  }
  return { ...answer, records };
}
/** The whole check of the chain, now. The answer comes when it is done. */
export const checkChain = async () => (await apiPost("/api/v1/evidence/check", {})).data;
export const askRecord = async (id) => (await apiGet(`${RECORDS}/${encodeURIComponent(id)}`)).data;
export const askCheck = async (id) => (await apiGet(`${RECORDS}/${encodeURIComponent(id)}/check`)).data;

/** The filters that a person chose, as the server names them. */
const filtersOf = ({ agent, kind, q }) => ({ agentId: agent, kind, q: q?.trim() });

/**
 * What to ask for next, after a page of answers. The list goes back in two parts: first the rest of today, then every
 * day before it. A cursor of the server belongs to the exact question that it came from, so the question comes along.
 */
export function nextStep(asked, answer) {
  if (answer.nextCursor) return { ...asked, cursor: answer.nextCursor };
  return asked.since === undefined ? null : { ...asked, since: undefined, cursor: undefined, until: asked.since - 1 };
}
export const today = (state, now = Date.now()) => ({ ...filtersOf(state), since: midnight(now) });

/** Puts newer answers over the older list: a record that both have is taken from the newer answer. */
export function merge(list, newer) {
  const fresh = new Map(newer.map((record) => [record.id, record]));
  const known = new Set(list.map(({ id }) => id));
  return [...newer.filter(({ id }) => !known.has(id)), ...list.map((record) => fresh.get(record.id) ?? record)];
}

/** Case files, newest first, the places of those that do not open, and the state of the kept copy. This asks the server to check every file, so ask rarely. */
export async function askFiles() {
  const { exports, unreadable, cache } = await apiGet("/audit/binders");
  return { list: [...(exports ?? [])].sort((a, b) => b.generatedTs - a.generatedTs), damaged: (unreadable ?? []).map(({ file }) => file), held: cache?.status === "HELD" };
}

/** Every agent that AMC knows. `ids`: all of them, `named`: those with settings of their own, where a name can stand. */
export async function askAgents() {
  const agents = (await apiGet("/agents")).agents ?? [];
  // The agent of the workspace itself can be missing in the answer.
  return { ids: [...new Set(["default", ...agents.map(({ id }) => id)])], named: agents.filter(({ hasConfig }) => hasConfig).map(({ id }) => id) };
}

/** Names of agents by id. An agent that has none, or whose settings cannot be read, keeps its id. */
export async function askNames(ids, named) {
  const pairs = await Promise.all([...new Set(ids)].map(async (id) => {
    if (!named.includes(id)) return [id, id];
    try {
      const { data } = await apiGet(`/api/v1/fleet/agents/${encodeURIComponent(id)}`);
      return [id, data?.agentName || id];
    } catch {
      return [id, id];
    }
  }));
  return Object.fromEntries(pairs);
}
