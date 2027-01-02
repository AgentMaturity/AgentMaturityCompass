/**
 * Ready groups of web sites from which package programs load. Only sites that such a program needs, and none that is made for
 * uploads or notes (`upload.pypi.org`, `crates.io`, `gist.github.com`, `api.github.com`). AMC sees the name of a site and not what
 * goes there, so the owner always reads that a command can also send something to it.
 */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { readFileBounded } from "../../utils/boundedRead.js";

export interface SiteSet {
  readonly id: "npm" | "python" | "rust" | "github";
  readonly title: string;
  /** What works with it. */
  readonly text: string;
  readonly sites: readonly string[];
  /** A folder with one of these files at its top uses it. */
  readonly files: readonly string[];
}
export const SITE_SETS: readonly SiteSet[] = [
  { id: "npm", title: "npm", text: "npm, pnpm and yarn install packages.", sites: ["registry.npmjs.org", "registry.yarnpkg.com"], files: ["package.json"] },
  { id: "python", title: "Python", text: "pip and uv install packages.", sites: ["pypi.org", "files.pythonhosted.org"], files: ["pyproject.toml", "requirements.txt", "setup.py", "Pipfile", "uv.lock"] },
  { id: "rust", title: "Rust", text: "cargo loads crates.", sites: ["index.crates.io", "static.crates.io"], files: ["Cargo.toml"] },
  { id: "github", title: "GitHub, to fetch", text: "git fetch and git clone work with public projects over https. A command has no sign-in of yours there.",
    sites: ["github.com", "codeload.github.com", "objects.githubusercontent.com", "raw.githubusercontent.com", "release-assets.githubusercontent.com"], files: [] }
];

const there = (path: string): boolean => { try { return lstatSync(path).isFile(); } catch { return false; } };
/** Whether this folder uses the group: one of its files lies at the top, or Git names GitHub over https. It only looks. */
export function setFits(workspace: string, { id, files }: SiteSet): boolean {
  if (id !== "github") return files.some((name) => there(join(workspace, name)));
  const config = join(workspace, ".git", "config");
  try { return there(config) && /https:\/\/(?:[^\s/@]*@)?github\.com\//.test(readFileBounded(config, 256 * 1024).toString("utf8")); } catch { return false; }
}

/** `npm` in place of its sites, so that a person types one word. */
export const setOf = (site: string): SiteSet | undefined => SITE_SETS.find(({ sites }) => sites.includes(site));
export const siteOrGroup = (site: string): string => setOf(site)?.id ?? site;
