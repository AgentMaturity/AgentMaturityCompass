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

/** Does the whole path match? `reach[j]`: the first i tokens can match the first j characters. */
export function matchPathGlob(matcher: PathMatcher, path: string): boolean {
  if (path.length > PATH_GLOB_LIMITS.pathChars) return false;
  let reach = new Array<boolean>(path.length + 1).fill(false);
  reach[0] = true;
  for (const token of matcher) {
    const next = new Array<boolean>(path.length + 1).fill(false);
    let seen = false; // some reach[k] with k < j: where a `**/` run could have started
    for (let j = 0; j <= path.length; j++) {
      const before = j > 0 && next[j - 1] === true;
      const ch = j > 0 ? path[j - 1] : "";
      if (token.kind === "char") next[j] = j > 0 && reach[j - 1] === true && ch === token.char;
      else if (token.kind === "one") next[j] = j > 0 && reach[j - 1] === true && ch !== "/";
      else if (token.kind === "star") next[j] = reach[j] === true || (before && ch !== "/");
      else if (token.kind === "globstar") next[j] = reach[j] === true || before;
      else next[j] = reach[j] === true || (seen && ch === "/"); // `**/`: zero segments, or a run ending just after a `/`
      seen ||= reach[j] === true;
    }
    reach = next;
  }
  return reach[path.length] === true;
}
