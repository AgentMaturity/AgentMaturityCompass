/** The name of a site as people write it in a list, "example.org". It covers every name below it, "www.example.org". */
import { domainToASCII } from "node:url";

/** The name in small letters, or null: an address with a path, a number, a star or a single word is no name of a site. */
export function siteName(typed: string): string | null {
  const name = domainToASCII(typed.trim());
  return name.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(name) ? name : null;
}

/** The first of these sites that `name` is, or lies below. */
export const siteAbove = (name: string, sites: readonly string[]): string | undefined => sites.find(site => name === site || name.endsWith(`.${site}`));
