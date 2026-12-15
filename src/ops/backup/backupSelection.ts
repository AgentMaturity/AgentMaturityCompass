/**
 * The archive and Activate must interpret the same signed paths. Only exclusions have
 * historically allowed a leading slash as workspace-relative shorthand. Never resolve
 * parent traversals, drive letters or absolute includes against the machine's root.
 */
export function backupSelection(include: readonly string[], exclude: readonly string[]) {
  function normalize(path: string, kind: "includes" | "exclusions"): string {
    const segments = path.split(/[\\/]/).filter(s => s !== "" && s !== ".");
    if (path === "" || path.includes("\0") || segments.includes("..") || /^[a-z]:/i.test(segments[0] ?? "") ||
        (kind === "includes" && /^[\\/]/.test(path))) {
      throw new Error(`backup ${kind} must stay within the explicit workspace`);
    }
    return segments.join("/") || ".";
  }
  const roots = [...new Set(include.map(p => normalize(p, "includes")))];
  const omitted = [...new Set(exclude.map(p => normalize(p, "exclusions")))];
  const under = (dir: string, path: string) => dir === "." || dir === path || path.startsWith(dir + "/");
  const excludes = (path: string) => omitted.some(dir => under(dir, path));
  const selects = (path: string) => roots.some(dir => under(dir, path)) && !excludes(path);
  const touchesExclusion = (path: string) => excludes(path) || omitted.some(dir => under(path, dir));
  return { roots, excludes, selects, touchesExclusion };
}
