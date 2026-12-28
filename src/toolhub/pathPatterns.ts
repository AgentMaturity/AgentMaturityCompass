/** How the paths of a signed tool row are read, in one place: for a call that names a path, and for a text search that finds files. */
import { nameInFolder } from "./copyPlaces.js";

function globToRegex(glob: string, flags = ""): RegExp {
  const escaped = glob.replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "::GLOBSTAR::")
    .replace(/\*/g, "[^/]*")
    .replace(/::GLOBSTAR::/g, ".*");
  return new RegExp(`^${escaped}$`, flags);
}

/**
 * Why a path is refused, or null. The path is written from the workspace folder with `/`; "" is that folder itself. What is
 * closed in the folder is closed in every copy of it too, for each chat and at the same place.
 */
export function pathPatterns(allow: readonly string[], deny: readonly string[]): (rel: string) => string | null {
  const allowed = allow.map((pattern) => globToRegex(pattern)), denied = deny.map((pattern) => globToRegex(pattern.normalize("NFC"), "i"));
  return (rel) => {
    const relWithDot = rel ? (rel.startsWith(".") ? rel : `./${rel}`) : "./";
    if (allowed.length > 0 && !allowed.some((pattern) => pattern.test(relWithDot))) return `path '${relWithDot}' not in allowlist`;
    // Asked for the name with and without `./` in front, so a deny holds at the top of the workspace as it does in a folder.
    // Case-insensitive, so a deny holds against `.AMC` on a case-insensitive volume, and letters with accents are compared in
    // one spelling, whichever of the two the disk or the pattern uses. Both can only deny more.
    const names = [rel, nameInFolder(rel) ?? ""].filter(Boolean).flatMap((name) => [name, `./${name}`]).concat(rel ? [] : [relWithDot]).map((name) => name.normalize("NFC"));
    return denied.some((pattern) => names.some((name) => pattern.test(name))) ? `path '${relWithDot}' blocked by denylist` : null;
  };
}
