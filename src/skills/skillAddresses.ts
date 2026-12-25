import { sha256Hex } from "../utils/hash.js";

/**
 * Which web and mail addresses a skill names, for the person who reads it before a yes. This is a hint and not a check: an
 * address can be written in ways that no pattern sees, so an empty list means "AMC saw none" and never "there is none".
 */
interface SkillAddress {
  readonly address: string;
  /** The version that a person accepted last did not name it. */
  readonly new?: true;
}
export interface SkillAddresses {
  /** At most twenty of each, the new ones first. One longer than 200 characters is cut and ends with `…`. */
  readonly web: readonly SkillAddress[];
  readonly mail: readonly SkillAddress[];
  /** How many more it names than the ones listed. */
  readonly more: number;
  /**
   * What AMC knows of the version a person accepted before this one. `none`: this one is accepted, or none ever was.
   * `known`: the new addresses are marked. `unknown`: another version was accepted, and AMC does not know what it named.
   */
  readonly before: "none" | "known" | "unknown";
  /** Files that AMC did not look into for this: they usually hold keys, or are not text it can show. */
  readonly leftOut: readonly string[];
}

const MOST = 20, LONGEST = 200, MOST_REMEMBERED = 500;

// Every part has a longest length, so a long text without an address costs no more than one pass over it.
const REST = String.raw`[^\s<>"'${"`"}()[\]|\\^\p{C}]*`;
/** `https://…` and every other `name://`, `www.…`, a name with a path (`bun.sh/install`), a name with a well-known ending, four numbers. */
const WEB = new RegExp([
  String.raw`(?<![\p{L}\p{N}_@./-])(?:`,
  String.raw`[a-z][a-z\d+.-]{0,30}:\/\/(?:\[[\da-f:.]{2,45}\])?`,
  String.raw`|www\.(?=[\p{L}\p{N}])`,
  String.raw`|(?:[a-z\d-]{1,63}\.){1,20}(?:(?!(?:[jt]sx?|json|txt|html?|css|ya?ml|toml)\/)[a-z]{2,24}(?=\/[\w~%-])`,
  String.raw`|(?:com|net|org|edu|gov|io|ai|co|eu|biz|xyz|ru|cn|uk|de)(?![\w(=-]|\.\w))`,
  String.raw`|(?:\d{1,3}\.){3}\d{1,3}(?![\w.]))`,
  REST
].join(""), "giu");
const MAIL = /@(?<=([\p{L}\p{N}_.%+-]{1,64})@)((?:[\p{L}\p{N}-]{1,63}\.){1,8}\p{L}{2,24})(?![\p{L}\p{N}_-])/gu;

interface Found { readonly web: readonly string[]; readonly mail: readonly string[] }

/** In the order in which they stand there, each once. Hidden characters are taken out first: they would split an address. */
export function addressesIn(texts: readonly string[]): Found {
  const web = new Set<string>(), mail = new Set<string>();
  for (const text of texts) {
    const rest = text.replace(/\p{Cf}/gu, "").replace(WEB, found => {
      // `{host}.example` is a gap in the address. A `}` alone belongs to the text around it.
      const address = (found.includes("{") ? found : found.replace(/\}.*$/u, "")).replace(/[.,;:!?*_~]+$/, "");
      if (!/^file:|:\/*$/i.test(address)) web.add(address);
      return " ";
    });
    for (const [, name, host] of rest.matchAll(MAIL)) mail.add(`${name}@${host}`);
  }
  return { web: [...web], mail: [...mail] };
}

const mark = (address: string): string => sha256Hex(Buffer.from(address)).slice(0, 16);
/** What AMC keeps of them with a yes, to mark new ones later. Undefined when there are too many to keep them all. */
export function rememberAddresses({ web, mail }: Found): string[] | undefined {
  const all = [...web, ...mail];
  return all.length > MOST_REMEMBERED ? undefined : all.map(mark);
}

/** `before` is what `rememberAddresses` kept of the version a person accepted last. */
export function describeAddresses(found: Found, before: readonly string[] | "none" | "unknown", leftOut: readonly string[]): SkillAddresses {
  const old = typeof before === "string" ? null : new Set(before);
  const cut = (address: string): string => address.length <= LONGEST ? address : `${[...address].slice(0, LONGEST - 1).join("")}…`;
  const list = (addresses: readonly string[]): SkillAddress[] => {
    const [fresh, known] = [true, false].map(wanted => addresses.filter(one => (old !== null && !old.has(mark(one))) === wanted)) as [string[], string[]];
    return [...fresh.map((one): SkillAddress => ({ address: cut(one), new: true })), ...known.map(one => ({ address: cut(one) }))].slice(0, MOST);
  };
  const web = list(found.web), mail = list(found.mail);
  return { web, mail, more: found.web.length + found.mail.length - web.length - mail.length, before: typeof before === "string" ? before : "known", leftOut };
}
