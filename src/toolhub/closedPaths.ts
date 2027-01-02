import { compilePathGlob, matchPathGlob, PATH_GLOB_LIMITS } from "../skills/skillPathGlob.js";
import { protectedPathGlobs } from "./protectedPaths.js";

/**
 * Deny globs every filesystem entry carries.
 *
 * These name the protected paths in the file an operator actually reads.
 * Deleting them from a signed config changes nothing — `pathAllowedByPatterns`
 * refuses these locations before any list is consulted — but a policy nobody
 * can see is a policy nobody can audit, and this is the file they audit.
 */
export const PROTECTED_DENY_GLOBS = [...protectedPathGlobs(), "**/.git/**"];

/** Files that usually hold secrets: the coding profile's file tools never read or write them. */
export const SECRET_PATHS = ["**/.env", "**/.env.*", "**/*.env", "**/.envrc", "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx",
  "**/id_rsa*", "**/id_dsa*", "**/id_ecdsa*", "**/id_ed25519*", "**/.ssh/**", "**/.aws/**", "**/.gnupg/**", "**/.netrc", "**/.npmrc",
  "**/.pypirc", "**/.git-credentials", "**/credentials.json", "**/.credentials.json", "**/auth.json", "**/token.json", "**/secrets/**"];

const CLOSED = [...PROTECTED_DENY_GLOBS, ...SECRET_PATHS].map(compilePathGlob);

/**
 * Is this path of a skill's file, written from the skill's folder, on one of the lists? `skill.load` keeps to both, so a
 * skill's folder is no way around the tools policy. Upper and lower case are one, as for the file tools. A path too long to
 * compare counts as closed.
 */
export const isClosedPath = (path: string): boolean =>
  path.length > PATH_GLOB_LIMITS.pathChars || CLOSED.some(glob => matchPathGlob(glob, path.toLowerCase()));
