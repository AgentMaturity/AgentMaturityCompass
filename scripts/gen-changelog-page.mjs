#!/usr/bin/env node
/**
 * Renders the newest CHANGELOG.md release into website/changelog.html.
 *
 * The page was hand-maintained, so every release broke
 * publicChangelogBrand.test.ts: the test requires an `<h2 id="release-x-y-z">`
 * matching package.json plus every bullet of the newest section, and cutting a
 * version satisfied neither until someone edited the HTML by hand. Same drift
 * shape as the counts and the API reference — a published claim kept true by
 * memory rather than by a generator.
 *
 * Only the newest entry is generated; older entries on the page are left alone
 * so previously published wording is never silently rewritten.
 *
 *   node scripts/gen-changelog-page.mjs           rewrite the page
 *   node scripts/gen-changelog-page.mjs --check   fail if it is stale
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const check = process.argv.includes("--check");

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
const pagePath = join(root, "website", "changelog.html");
const page = readFileSync(pagePath, "utf8");

const version = pkg.version;
// The published release, not package.json, decides which entry is "Current release": a source version that has
// not been released yet is labelled as the unreleased source build.
const published = JSON.parse(readFileSync(join(root, "website", "publication-status.json"), "utf8")).channels?.githubRelease?.version;
if (typeof published !== "string") {
  console.error("changelog page: website/publication-status.json has no channels.githubRelease.version");
  process.exit(1);
}
const semver = (v) => v.split(".").map(Number);
const newer = (a, b) => {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};
const kickerFor = (v) => (v === published ? "Current release" : newer(v, published) ? "Unreleased source build" : "Previous release");
/** Every release entry's kicker follows its version's publication state. */
const relabel = (html) =>
  html.replace(
    /<p class="release-kicker">[^<]*<\/p>(\s*<h2 id="release-[\d-]+">(\d+\.\d+\.\d+)<\/h2>)/g,
    (_whole, rest, v) => `<p class="release-kicker">${kickerFor(v)}</p>${rest}`
  );
const slug = version.replaceAll(".", "-");
const anchor = version.replaceAll(".", "");

const sections = changelog.split(/^## /m);
const latestHeader = /^(\d+\.\d+\.\d+)/.exec(sections[1] ?? "")?.[1];
if (latestHeader !== version) {
  console.error(
    `changelog page: CHANGELOG.md newest entry is ${latestHeader ?? "(none)"}, package.json is ${version}.\n` +
      `  Run: npx changeset version`
  );
  process.exit(1);
}

const escape = (text) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** `code` spans become <code>, matching the existing page's markup. */
const renderInline = (text) =>
  escape(text).replace(/(?<!`)(`+)(?!`)(.*?)(?<!`)\1(?!`)/g, (_span, _fence, code) => {
    const padded = code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "";
    return `<code>${padded ? code.slice(1, -1) : code}</code>`;
  });

// Inline code does not introduce a word boundary; decode entities after stripping tags.
const visibleText = (html) => html
  .replace(/<\/?code>/g, "")
  .replace(/<[^>]+>/g, " ")
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'")
  .replace(/&amp;/g, "&")
  .replace(/\s+/g, " ")
  .trim();

const groupsFor = (section) => {
  const groups = [];
  // `\Z` is a Python anchor, not a JavaScript one — in JS it is a literal "Z",
  // so the final group in a section (usually Patch) never matched and its
  // bullets were silently dropped from the page. `(?![\s\S])` is end-of-input.
  for (const match of section.matchAll(/^### (.+?) Changes$\n([\s\S]*?)(?=^### |(?![\s\S]))/gm)) {
    const kind = match[1];
    const bullets = Array.from(match[2].matchAll(/^- (?:[a-f0-9]+: )?(.+)$/gm), (m) => m[1]);
    if (bullets.length > 0) groups.push({ kind, bullets });
  }
  return groups;
};

const groups = groupsFor(sections[1] ?? "");
if (groups.length === 0) {
  console.error(`changelog page: no change bullets found under ## ${version} in CHANGELOG.md`);
  process.exit(1);
}

const summary =
  groups.find((g) => g.kind === "Minor")?.bullets[0] ??
  groups[0].bullets[0];

const entry = `    <article class="release-entry" aria-labelledby="release-${slug}">
      <header class="release-header">
        <div>
          <p class="release-kicker">${kickerFor(version)}</p>
          <h2 id="release-${slug}">${version}</h2>
        </div>
        <a class="release-source-link" href="https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/CHANGELOG.md#${anchor}" target="_blank" rel="noopener">Verify source entry</a>
      </header>

      <p class="release-summary">${renderInline(summary)}</p>
${groups
  .map(
    (group) => `
      <section class="change-group" aria-labelledby="release-${slug} ${group.kind.toLowerCase()}-changes-${slug}">
        <h3 id="${group.kind.toLowerCase()}-changes-${slug}">${group.kind} changes</h3>
        <ul>
${group.bullets.map((b) => `          <li>${renderInline(b)}</li>`).join("\n")}
        </ul>
      </section>`
  )
  .join("\n")}
    </article>`;

// Prepend the new entry; relabel() then sets every entry's kicker from the published version.
const alreadyPublished = page.includes(`<h2 id="release-${slug}">`);
const marker = '    <article class="release-entry"';
const at = page.indexOf(marker);
if (at === -1) {
  console.error("changelog page: could not find the first <article class=\"release-entry\"> to insert before.");
  process.exit(1);
}
const updated = relabel(alreadyPublished ? page : `${page.slice(0, at)}${entry}\n\n${page.slice(at)}`);

if (check) {
  const missing = [];
  const heading = `<h2 id="release-${slug}">${version}</h2>`;
  const latestEntry = page.split("</article>").find((section) => section.includes(heading));
  if (!latestEntry) {
    missing.push(`no <h2 id="release-${slug}"> section`);
  }
  if (relabel(page) !== page) missing.push(`a release kicker does not match publication-status.json (published ${published})`);
  const visibleBullets = new Set(Array.from((latestEntry ?? "").matchAll(/<li>([\s\S]*?)<\/li>/g), (match) => visibleText(match[1])));
  for (const group of groups) {
    for (const bullet of group.bullets) {
      if (!visibleBullets.has(visibleText(renderInline(bullet)))) {
        missing.push(`bullet not on the page: ${bullet.slice(0, 60)}...`);
      }
    }
  }
  if (missing.length > 0) {
    console.error(
      `website/changelog.html is stale for ${version}:\n` +
        missing.map((m) => `  - ${m}`).join("\n") +
        `\n  Run: node scripts/gen-changelog-page.mjs`
    );
    process.exit(1);
  }
  console.log(`website/changelog.html is current for ${version}.`);
  process.exit(0);
}

writeFileSync(pagePath, updated);
console.log(
  alreadyPublished && updated === page
    ? `website/changelog.html already carries ${version}.`
    : `website/changelog.html updated for ${version}.`
);
