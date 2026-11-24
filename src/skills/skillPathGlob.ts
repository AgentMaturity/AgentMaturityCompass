/**
 * HP-29 `paths` globs: skill authors' text, so they are never compiled to a regular expression. The matcher is a
 * table walk over (pattern token, path character), linear in pattern length times path length, with no backtracking.
 *
 * Grammar: `*` any run inside one segment, `**` any run across segments, `**\/` zero or more whole segments, `?` one
 * character other than `/`; everything else is literal (no braces, no classes). Limits checked when the frontmatter is
 * read: at most 16 globs, 256 characters each, 8 wildcards each after runs of `*` are collapsed to `**`.
 */
export const PATH_GLOB_LIMITS = Object.freeze({ globs: 16, chars: 256, wildcards: 8, pathChars: 1024 });

type Token = { readonly kind: "char"; readonly char: string } | { readonly kind: "one" | "star" | "globstar" | "dirs" };
export type PathMatcher = readonly Token[];

/** Collapse `***…` to `**`. */
export const collapseStars = (glob: string): string => glob.replace(/\*{3,}/g, "**");

/** Why this glob is refused, or null. Run on the collapsed glob. */
export function pathGlobProblem(glob: string): string | null {
  if (glob.length > PATH_GLOB_LIMITS.chars) return `a paths glob is longer than ${PATH_GLOB_LIMITS.chars} characters`;
  const wildcards = (glob.match(/\*\*|\*|\?/g) ?? []).length;
  return wildcards > PATH_GLOB_LIMITS.wildcards ? `a paths glob has more than ${PATH_GLOB_LIMITS.wildcards} wildcards` : null;
}

export function compilePathGlob(glob: string): PathMatcher {
  const tokens: Token[] = [];
  const text = collapseStars(glob);
  for (let at = 0; at < text.length; at++) {
    if (text.startsWith("**/", at)) { tokens.push({ kind: "dirs" }); at += 2; }
    else if (text.startsWith("**", at)) { tokens.push({ kind: "globstar" }); at += 1; }
    else if (text[at] === "*") tokens.push({ kind: "star" });
    else if (text[at] === "?") tokens.push({ kind: "one" });
    else tokens.push({ kind: "char", char: text[at]! });
  }
  return tokens;
}

/** Does the whole path match? `reach[j]`: the tokens so far can match the first j characters. Two buffers, swapped. */
export function matchPathGlob(matcher: PathMatcher, path: string): boolean {
  const n = path.length;
  if (n > PATH_GLOB_LIMITS.pathChars) return false;
  let reach = new Uint8Array(n + 1), next = new Uint8Array(n + 1);
  reach[0] = 1;
  const SLASH = 47;
  for (const token of matcher) {
    const code = token.kind === "char" ? token.char.charCodeAt(0) : -1;
    let seen = 0; // some reach[k] with k < j: where a `**/` run could have started
    for (let j = 0; j <= n; j++) {
      const ch = j > 0 ? path.charCodeAt(j - 1) : -1;
      const prev = j > 0 ? reach[j - 1]! : 0, before = j > 0 ? next[j - 1]! : 0;
      let value: number;
      if (token.kind === "char") value = prev & (ch === code ? 1 : 0);
      else if (token.kind === "one") value = prev & (ch !== SLASH && j > 0 ? 1 : 0);
      else if (token.kind === "star") value = reach[j]! | (before & (ch !== SLASH ? 1 : 0));
      else if (token.kind === "globstar") value = reach[j]! | before;
      else value = reach[j]! | (seen & (ch === SLASH ? 1 : 0)); // `**/`: zero segments, or a run ending just after a `/`
      next[j] = value;
      seen |= reach[j]!;
    }
    [reach, next] = [next, reach];
  }
  return reach[n] === 1;
}

/** Budgets across one catalog: the most recent touched paths considered, and the glob characters of all skills together. */
export const PATH_ACTIVATION_LIMITS = Object.freeze({ touched: 512, catalogGlobChars: 16_384 });

/**
 * The skills (by name, in name order) whose globs fit the catalog budget; the rest are never path-activated and say so.
 */
export function pathBudget(skills: readonly { readonly name: string; readonly paths?: readonly string[] }[]): { readonly within: ReadonlySet<string>; readonly over: ReadonlySet<string> } {
  const within = new Set<string>(), over = new Set<string>();
  let used = 0;
  for (const skill of [...skills].filter(one => one.paths !== undefined).sort((a, b) => a.name.localeCompare(b.name))) {
    used += skill.paths!.reduce((sum, glob) => sum + glob.length, 0);
    (used <= PATH_ACTIVATION_LIMITS.catalogGlobChars ? within : over).add(skill.name);
  }
  return { within, over };
}
