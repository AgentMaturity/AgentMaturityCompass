/**
 * What a row of the signed list of destinations can hold. The list itself and the address that an owner types follow this
 * one rule, so AMC never keeps an address that the list cannot take later.
 */
import { isIP } from "node:net";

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
