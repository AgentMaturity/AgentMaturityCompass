import { word } from "./mark.mjs";
import { land } from "./art.mjs";

export const repo = "https://github.com/AgentMaturity/AgentMaturityCompass";
const primary = [["index.html#o-how", "How it works"], ["verify.html", "Check a file"], ["docs/", "Docs"], ["open.html", "Source code"]];
const other = [
  ["open.html#o-safety", "Report a security problem"], ["accessibility.html", "Accessibility"],
  ["playground.html", "Playground"], ["demo.html", "Terminal demo"], ["a4.html", "Build an agent"],
  ["methodology.html", "Methodology"], ["executive.html", "Executive overview"], ["compliance.html", "Frameworks"],
  ["compare.html", "Compare"], ["api.html", "API"], ["changelog.html", "Release notes"], ["blog/", "Blog"],
  ["blog.html", "Blog archive"], ["vs-promptfoo.html", "AMC and Promptfoo"], ["spec/", "Specification"]
];
export function frame(file, root = "") {
  const links = rows => rows.map(([url, text]) =>
    `<a href="${root}${url}"${url === file || (url === "docs/" && file === "docs/index.html") ? ' aria-current="page"' : ""}>${text}</a>`).join("");
  const head = `<link rel="icon" href="${root}look/needle.svg" type="image/svg+xml">
<script src="${root}look/theme.js"></script>
${["tokens", "base", "outside", "site"].map(name => `<link rel="stylesheet" href="${root}look/${name}.css">`).join("\n")}
<script defer src="${root}look/site.js"></script>`;
  const top = `<header class="o-top"><a class="o-home" href="${root || "./"}" aria-label="AMC, first page">${word(23).replace(' style="--h:23px"', "")}</a>
<nav class="o-nav" aria-label="AMC website">${links(primary)}</nav>
<div class="o-tools"><details class="o-fold"><summary class="btn o-menu">Menu</summary><nav class="pane" aria-label="AMC menu">${links(primary)}</nav></details>
<select hidden id="o-theme" aria-label="Appearance"><option value="auto">Auto</option><option value="dark">Dark</option><option value="light">Light</option></select>
<a class="btn o-get" href="${root}get.html"${file === "get.html" ? ' aria-current="page"' : ""}>Get AMC</a></div></header>`;
  const foot = `<footer class="o-foot" data-theme="dark"><div class="o-foot-in"><nav aria-label="All pages of the website">${links([...primary, ...other])}<a href="${repo}" target="_blank" rel="noopener">GitHub</a></nav>
<p class="small">MIT licence. Copyright 2026 Agent Maturity Compass. Evidence over claims.</p></div>
<div class="o-giant" aria-hidden="true">${land(9, 300)}${word(100).replace(' style="--h:100px"', "")}</div></footer>`;
  return { head, top, foot };
}
export function page(file, title, description, content, extra = "", root = "") {
  const { head, top, foot } = frame(file, root);
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | Agent Maturity Compass</title>
<meta name="description" content="${description}">
<meta property="og:title" content="${title}"><meta property="og:description" content="${description}">
<meta property="og:image" content="https://agentmaturity.co/og-card.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="https://agentmaturity.co/${file.replace(/(^|\/)index\.html$/, "$1")}">
${head}
${extra}
</head>
<body id="app" class="world o-world">
<a href="#main-content" class="skip-link">Skip to content</a>
<div class="sky"></div><canvas class="field" aria-hidden="true"></canvas>
${top}
<main class="page" id="main-content" tabindex="-1">
${content}
</main>
${foot}
</body></html>
`;
}
