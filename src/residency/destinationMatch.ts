/**
 * What a row of the signed list of destinations can hold, and which request it covers. The list itself and the address
 * that an owner types follow one rule, so AMC never keeps an address that the list cannot take later.
 */
import { isIP } from "node:net";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import type { DestinationRecordV1, EgressChannel } from "./types.js";

const NAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const MOST_IN_A_NAME = 253;

/** One host in small letters, or `*.example.org` for every name below it. */
export const validHost = (raw: string): boolean => {
  const host = raw.startsWith("*.") ? raw.slice(2) : raw;
  if (raw !== raw.toLowerCase() || raw.length > MOST_IN_A_NAME || host.endsWith(".")) return false;
  const ip = isIP(host.replace(/^\[|\]$/g, ""));
  if (raw.startsWith("*.")) return !ip && host.includes(".") && NAME.test(host);
  try { return new URL(`https://${host}`).hostname === host && (ip > 0 || NAME.test(host)); } catch { return false; }
};
export const validPrefix = (path: string): boolean => {
  try { return path.startsWith("/") && !path.startsWith("//") && path.length <= 2048 && !/[?#\\]/.test(path)
    && !/%(?:2e|2f|5c)/i.test(path) && new URL(path, "https://residency.invalid").pathname === path; } catch { return false; }
};

/** Why the list cannot hold this one address, in words for the owner. Null: it can. */
export function unlistable({ hostname, pathname }: URL): string | null {
  if (secretRegions(hostname + pathname).length > 0) return "The address seems to hold a key. Leave it out, because other people read the address.";
  if (hostname.includes("*")) return "A star stands for many servers. Name one, like ai.example.org.";
  if (!validHost(hostname)) {
    const sign = /[^a-z0-9.-]/.exec(hostname)?.[0];
    if (sign !== undefined) return `The sign ${sign} cannot stand in the name of a server. Only letters, digits, dots and hyphens can.`;
    if (hostname.endsWith(".")) return "Leave out the dot at the end of the server name.";
    return hostname.length > MOST_IN_A_NAME ? `The name of a server has at most ${MOST_IN_A_NAME} signs.` : "Each part of a server name begins and ends with a letter or a digit.";
  }
  if (validPrefix(pathname)) return null;
  return pathname.startsWith("//") ? "Write one slash behind the server name." : "Write the path without %2E, %2F and %5C.";
}

/** The port of an address, also where it stands there without a number. */
export const portOf = (url: URL): number => Number(url.port || (url.protocol === "https:" ? 443 : 80));
const hostMatches = (host: string, pattern: string): boolean => pattern.startsWith("*.")
  ? host !== pattern.slice(2) && host.endsWith(`.${pattern.slice(2)}`) : host === pattern;
const pathMatches = (path: string, prefix: string): boolean => prefix === "/" || path === prefix
  || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);

/** A row that an owner signed on the page. It names its AIs in its id, like `a4-ai-openai.openai-responses`. */
export const ownerAi = (row: DestinationRecordV1): boolean =>
  row.destinationId.startsWith("a4-ai-") && row.region?.code === "declared-by-owner";
export const idsOf = (row: DestinationRecordV1): string[] => row.destinationId.slice("a4-ai-".length).split(".");

/**
 * The rows that cover a request. Where several AIs of the owner's list answer at one server, the row that names the asking
 * AI counts. More than one row in the answer means that nobody can tell, and then nothing is sent.
 */
export function rowsFor(rows: readonly DestinationRecordV1[], channel: EgressChannel, url: URL, provider?: string): readonly DestinationRecordV1[] {
  const found = rows.filter(({ channels, match }) => channels.includes(channel)
    && match.hosts.some(pattern => hostMatches(url.hostname.toLowerCase(), pattern))
    && (match.port === undefined || match.port === portOf(url))
    && (match.pathPrefixes === undefined || match.pathPrefixes.some(prefix => pathMatches(url.pathname, prefix))));
  const named = found.every(ownerAi) ? found.filter(row => idsOf(row).some(id => id === provider)) : [];
  return named.length === 1 ? named : found;
}
