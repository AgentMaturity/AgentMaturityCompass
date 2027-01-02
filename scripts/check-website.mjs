// Run against a Pages build. A link has to work before any scripts run.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, join, posix } from "node:path";
import assert from "node:assert/strict";

const root = resolve(process.argv[2] ?? "website");
const files = readdirSync(root, { recursive: true });
const pages = files.filter(f => f.endsWith(".html"));
const read = file => readFileSync(join(root, file), "utf8");
const errors = new Set();
const origin = "https://agentmaturity.co";
const old = [
  "404", "a4", "accessibility", "api", "blog", "changelog", "compare", "compliance", "demo", "executive", "index",
  "lite", "methodology", "playground", "verify", "verify/score-check", "vs-promptfoo", "blog/index", "blog/amc-philosophy",
  "blog/eu-ai-act-agents", "blog/langchain-scoring-tutorial", "blog/the-84-point-gap", "docs/adapters", "docs/index",
  "docs/cli", "docs/getting-started", "docs/compliance", "docs/methodology",
  ...JSON.parse(read("industry-packs.json")).stations.map(s => "station-" + s.id)
];
for (const id of [...old, "get", "open", "install", "install/index"]) assert(pages.includes(id + ".html"), id);
const ids = new Map();
function check(file, ref, asset) {
  const url = new URL(ref.replaceAll("&amp;", "&"), origin + "/" + file);
  if (url.origin !== origin) {
    if (asset && url.protocol !== "data:") errors.add(file + " loads " + ref);
    return;
  }
  let target = decodeURIComponent(url.pathname.slice(1));
  if (!target || target.endsWith("/")) target += "index.html";
  if (!existsSync(join(root, target))) return errors.add(file + " → " + ref);
  if (!url.hash || !target.endsWith(".html")) return;
  if (!ids.has(target)) ids.set(target, new Set([...read(target).matchAll(/\b(?:id|name)=["']([^"']+)["']/gi)].map(m => m[1])));
  if (!ids.get(target).has(decodeURIComponent(url.hash.slice(1)))) errors.add(file + " → " + ref);
}
for (const file of pages) {
  const html = read(file).replace(/<!--[^]*?-->|<script\b[^>]*>[^]*?<\/script>/gi, tag => tag.startsWith("<!--") ? "" : tag.split(">")[0] + ">");
  if (!file.startsWith("api/")) {
    for (const token of ['class="skip-link"', 'id="main-content"', "<h1", 'class="o-top"']) {
      if (html.split(token).length !== 2) errors.add(file + " needs exactly one " + token);
    }
  }
  if (/(?:https?:)?\/\/(?:plausible\.io|cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com)\//i.test(html.replace(/<pre\b[^]*?<\/pre>/gi,""))) errors.add(file + " includes an outside resource");
  if (/<form\b[^>]*\baction=|<h[1-6][^>]*>\s*<\/h|\[object Object\]/i.test(html)) errors.add(file + " invalid content");
  for (const [tag, attr, ref] of html.matchAll(/<(?:a|img|link|script|source|iframe|video)\s[^>]*?\b(src|href)=["']([^"']+)["'][^>]*>/gi)) {
    if (/<link[^>]*rel=["'](?:canonical|alternate)/i.test(tag)) continue;
    check(file, ref, attr === "src" || /^<link/i.test(tag));
  }
}
for (const file of files.filter(name => name.endsWith(".css"))) {
  const css = read(file).replace(/\/\*[^]*?\*\//g, "");
  for (const [,url] of css.matchAll(/(?:url\(\s*|@import\s+(?!url\())["']?([^'")\s]+)/g)) {
    if (!url.startsWith("#")) check(file, url, true);
  }
}
for (const file of files.filter(name => name.endsWith(".js") && !/^(?:look\/swagger|docs\/vendor)\//.test(name))) {
  if (/document\.cookie\s*=|\.sendBeacon\(|\bfetch\(\s*["']https?:\/\//.test(read(file))) errors.add(file + " uses a cookie or an outside request");
}
const open = read("open.html");
for (const sentence of [
  "Guardrail text detectors use pattern checks. Accuracy not measured.",
  "The examples were drafted by AI. No expert has checked them, and they are not legal advice."
]) assert(open.includes(sentence), sentence);
for (const command of ["curl -fsSL https://agentmaturity.co/install-source.sh | sh", "irm https://agentmaturity.co/install-source.ps1 | iex"]) {
  assert(read("get.html").includes(`<code class="install-command">${command}</code>`),command);
}
for (const file of ["install.html","install/index.html","lite.html"]) {
  const refresh = read(file).match(/http-equiv="refresh" content="0;url=([^"]+)"/i);
  assert(refresh, file);
  check(file,refresh[1],false);
}
assert(!files.includes("look/later.md"), "Private roadmap in public build");
for (const file of files.filter(name => /\.(?:html|md|js|json|txt|xml|yaml|css)$/.test(name))) {
  const text = read(file);
  if (/\/Users\/[A-Za-z]/.test(text) || /Classification:\**\s*Internal/i.test(text)) errors.add(file + " internal content");
}
const map = read("sitemap.xml");
for (const [,url] of map.matchAll(/<loc>([^<]+)<\/loc>/g)) check("sitemap.xml",url,false);
for (const file of pages.filter(name => name.startsWith("docs/read/") || name.startsWith("spec/"))) {
  assert(map.includes("/"+file.replace(/(^|\/)index\.html$/, "$1")+"</loc>"), file);
}
// Count even the uncompressed bytes. Include imported sheets, the landscape
// and the example signature module. The industry examples load on approach.
const firstView = new Set(["index.html","look/light.js","look/seal.js","look/needle.svg"]);
for (const [,path] of read("index.html").matchAll(/<(?:link rel="(?:stylesheet|manifest)" href|script(?: defer)? src)="([^"]+)"/g)) firstView.add(path);
let bytes = 0;
for (const file of firstView) {
  const body = read(file);
  bytes += Buffer.byteLength(body);
  if (file.endsWith(".css")) {
    for (const [,path] of body.matchAll(/@import (?:url\()?["']([^"']+)/g)) firstView.add(posix.join(posix.dirname(file),path));
  }
}
assert(bytes < 200000, "First view over 200 KB");
process.stdout.write(`First view ${bytes} bytes before fonts.\n`);
assert.equal(errors.size, 0, [...errors].slice(0, 40).join("\n"));
process.stdout.write(`Checked ${pages.length} pages and ${old.length} old addresses.\n`);
