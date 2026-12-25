#!/usr/bin/env node
/**
 * P0-34: regenerate the two generated blocks of docs/releases/<version>.md from the pending .changeset/*.md, and
 * refuse notes whose "## Migration" section does not cite every breaking (major) changeset by name or that use a
 * banned claim word (D-03 vocabulary, scripts/docs-drift-check.mjs). Everything outside the blocks is hand-written.
 *
 *   npm run release:notes [-- --version X.Y.Z] [-- --check]
 *
 * The version defaults to the one `changeset version` gives from the last published release (plannedVersion).
 * Run it before the changesets are consumed; release:prepare does. With none pending, the notes are final and stay.
 * P1-41: a minor or patch release without a notes file gets weekly-train notes (trainNotes); a breaking one is refused.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findTruthClaims, findUnknownCommands, forbiddenSourceNames, loadKnownCommands } from "./docs-drift-check.mjs";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const PACKAGE = "agent-maturity-compass";
const LEVELS = ["major", "minor", "patch"];

/** @returns {{ slug: string; level: "major" | "minor" | "patch"; body: string }[]} */
export function readChangesets(root) {
  const dir = join(root, ".changeset");
  return readdirSync(dir).filter((file) => file.endsWith(".md") && file !== "README.md").sort().map((file) => {
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(readFileSync(join(dir, file), "utf8"));
    const level = match && new RegExp(`["']?${PACKAGE}["']?\\s*:\\s*["']?(major|minor|patch)\\b`).exec(match[1])?.[1];
    if (!level) throw new Error(`.changeset/${file} names no ${PACKAGE} bump in its front matter`);
    return { slug: file.slice(0, -3), level, body: match[2].replace(/^freeze-exception:.*$/gm, "").trim() };
  });
}

export function bumpVersion(version, level) {
  const [major, minor, patch] = version.split(".").map(Number);
  if (level === "major") return `${major + 1}.0.0`;
  if (level === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

/** The last npm release, as website/publication-status.json records it (update that record when a release ships). */
export function publishedVersion(root) {
  const status = JSON.parse(readFileSync(join(root, "website", "publication-status.json"), "utf8"));
  const published = status.channels?.npm?.version;
  if (!/^\d+\.\d+\.\d+$/.test(published ?? "")) throw new Error("website/publication-status.json records no published npm version");
  return published;
}

/** The version the pending changesets give from the last published release. */
export function plannedVersion(root, changesets = readChangesets(root)) {
  const published = publishedVersion(root);
  const level = LEVELS.find((candidate) => changesets.some((changeset) => changeset.level === candidate)) ?? null;
  return { published, level, version: level ? bumpVersion(published, level) : null };
}

/** The changeset's first paragraph, cut at a sentence boundary near `max` characters. */
export function summaryOf(body, max) {
  const paragraph = body.split(/\n\s*\n/)[0].replace(/\s+/g, " ").trim().replace(/^- /, "")
    .replace(/^Breaking:\s*(\w?)/, (_, first) => first.toUpperCase());
  if (paragraph.length <= max) return paragraph;
  const sentences = paragraph.split(/(?<=[.!?])\s+(?=[A-Z`"(])/);
  let summary = sentences[0];
  for (const sentence of sentences.slice(1)) {
    if (summary.length + 1 + sentence.length > max) break;
    summary = `${summary} ${sentence}`;
  }
  return summary;
}

export function renderBlocks(changesets) {
  const list = (level, max) => {
    const lines = changesets.filter((changeset) => changeset.level === level)
      .map((changeset) => `- ${summaryOf(changeset.body, max)} <!-- (\`${changeset.slug}\`) -->`);
    return lines.length ? lines.join("\n") : "- None.";
  };
  const count = (level) => changesets.filter((changeset) => changeset.level === level).length;
  return {
    breaking: `This release consumes ${changesets.length} changesets: ${count("major")} breaking (major), ${count("minor")} minor`
      + ` and ${count("patch")} patch.\n\n${list("major", 600)}`,
    changes: `### New and changed behaviour\n\n${list("minor", 300)}\n\n### Fixes\n\n${list("patch", 300)}`
  };
}

export function applyBlocks(text, blocks) {
  let out = text;
  for (const [name, content] of Object.entries(blocks)) {
    const pattern = new RegExp(`<!-- release-notes:${name} -->[\\s\\S]*?<!-- /release-notes:${name} -->`);
    if (!pattern.test(out)) throw new Error(`release notes lack the <!-- release-notes:${name} --> block`);
    out = out.replace(pattern, () => `<!-- release-notes:${name} -->\n${content}\n<!-- /release-notes:${name} -->`);
  }
  return out;
}

/** Breaking changesets that the hand-written "## Migration" section does not name as `slug`. */
export function uncoveredBreaking(text, changesets) {
  const start = text.search(/^## Migration\b/m);
  const rest = start < 0 ? "" : text.slice(start + 1);
  const end = rest.search(/^## /m);
  const section = end < 0 ? rest : rest.slice(0, end);
  return changesets.filter((changeset) => changeset.level === "major" && !section.includes(`\`${changeset.slug}\``))
    .map((changeset) => changeset.slug);
}

/**
 * website/changelog.html shows each changeset's first line, and docs-drift checks that page in the release gate. Check
 * the lines while the changesets are still pending, so a release is refused before anything is consumed.
 */
export function pageLineProblems(root, changesets) {
  const inventory = join(root, "docs", "CLI_COMMAND_INVENTORY.md");
  const known = existsSync(inventory) ? loadKnownCommands(readFileSync(inventory, "utf8")) : null;
  return changesets.flatMap(({ slug, body }) => {
    const line = body.split("\n")[0];
    return [
      ...(known ? findUnknownCommands("changelog.md", line, known) : []).map((found) =>
        `changeset \`${slug}\`: the changelog page would name \`${found.command}\`, which docs/CLI_COMMAND_INVENTORY.md does not list`),
      ...forbiddenSourceNames.filter((pattern) => pattern.test(line)).map((pattern) =>
        `changeset \`${slug}\`: the changelog page would match the forbidden name ${pattern}`),
      ...findTruthClaims("changelog.md", line).map((claim) => `changeset \`${slug}\`: banned claim word "${claim.match}" on the changelog page`)
    ];
  });
}

/**
 * P1-41: notes for a weekly minor or patch release that has no hand-written notes. Its prose names no change; the
 * changes are the generated blocks. Reviewed, and its Summary edited by hand, in the version pull request.
 */
export function trainNotes(version, changesets) {
  const level = LEVELS.find((candidate) => changesets.some((changeset) => changeset.level === candidate)) ?? "patch";
  return `# AMC ${version}

<!-- P1-41: written by release:prepare from the pending changesets because no hand-written notes existed. Review it in the version pull request and edit the Summary by hand. \`npm run release:notes\` regenerates the two blocks. -->

## Summary

${version} is a ${level} release from the weekly release train (docs/RELEASE_CADENCE.md). It contains the changesets listed below; CHANGELOG.md has their full text.

## Breaking changes

<!-- release-notes:breaking -->
<!-- /release-notes:breaking -->

## Migration

None: this release has no breaking (major) changesets.

## Changes

<!-- release-notes:changes -->
<!-- /release-notes:changes -->

## Verify this release

- Checksums: download \`SHA256SUMS\` from the GitHub release and run \`sha256sum -c SHA256SUMS\` beside the assets.
- npm provenance: after \`npm install agent-maturity-compass@${version}\`, run \`npm audit signatures\` in that project.
- Signed bundle: take the release public key from the tag (\`git show v${version}:trust/amc-release-signing.pub > amc-release-signing.pub\`), check its fingerprint against the copies published outside the repository, then run \`amc release verify amc-${version}.amcrelease --pubkey amc-release-signing.pub\`. Never verify against a key the bundle carries.
`;
}

export function generateReleaseNotes(root, version, changesets = readChangesets(root)) {
  const relative = `docs/releases/${version}.md`;
  const path = join(root, relative);
  const exists = existsSync(path);
  if (!exists && changesets.some((changeset) => changeset.level === "major")) {
    throw new Error(`${relative} is missing: a breaking release needs hand-written notes and migration steps first, as in docs/releases/2.0.0.md`);
  }
  const before = exists ? readFileSync(path, "utf8") : "";
  const after = applyBlocks(before || trainNotes(version, changesets), renderBlocks(changesets));
  const problems = [
    ...changesets.filter(({ level, body }) => level !== "major" &&
      /(?:^[ \t]*(?:[-*+][ \t]+)?|[.!?]\s+)(?:this is a breaking change\b|breaking(?: change)?:)/im.test(body))
      .map(({ slug }) => `changeset \`${slug}\` declares a breaking change and needs a major bump with migration steps`),
    ...uncoveredBreaking(after, changesets).map((slug) => `breaking changeset \`${slug}\` is not cited in the Migration section`),
    ...findTruthClaims(relative, after).map((claim) => `line ${claim.line}: banned claim word "${claim.match}": ${claim.context}`),
    ...pageLineProblems(root, changesets)
  ];
  return { path, relative, before, after, problems };
}

if (isEntrypoint(import.meta.url)) {
  const root = process.cwd();
  const args = process.argv.slice(2);
  const changesets = readChangesets(root);
  if (changesets.length === 0) {
    console.log("No pending changesets: the release notes were generated before they were consumed and stay as they are.");
  } else {
    const at = args.indexOf("--version");
    const version = at >= 0 ? args[at + 1] : plannedVersion(root, changesets).version;
    const notes = generateReleaseNotes(root, version, changesets);
    for (const problem of notes.problems) console.error(`${notes.relative}: ${problem}`);
    if (args.includes("--check")) {
      if (notes.after !== notes.before) console.error(`${notes.relative} is stale: run npm run release:notes`);
      if (notes.after !== notes.before || notes.problems.length) process.exitCode = 1;
    } else {
      writeFileSync(notes.path, notes.after);
      console.log(`${notes.relative}: ${changesets.length} changesets rendered.`);
      if (notes.problems.length) process.exitCode = 1;
    }
  }
}
