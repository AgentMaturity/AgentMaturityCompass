import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { Marked } from "marked";
import { page, repo } from "./frame.mjs";
import { ico } from "./icons.mjs";

const jobs = [
  ["Ask your first question","FIRST_FIVE_MINUTES","NATIVE_AGENT_WORKFLOW"],
  ["Try a ChatGPT plan with Codex","SIGN_IN_WITH_CLAUDE_OR_CHATGPT","SIGN_IN_WITH_CLAUDE_OR_CHATGPT"],
  ["Connect an AI","CONNECT","CONNECTORS"],
  ["Bring skills from Claude Code or Codex","NATIVE_SKILLS#importing-from-claude-code-or-codex","NATIVE_SKILLS#importing-from-claude-code-or-codex"],
  ["Write a skill","NATIVE_SKILLS","NATIVE_SKILLS"],
  ["Give an agent its first job","START_HERE","GETTING_STARTED"],
  ["Decide what needs approval","APPROVALS","DUAL_CONTROL_APPROVALS"],
  ["Read a record","EVIDENCE_TRUST","EVIDENCE_TRUST"],
  ["Check it in your pipeline","CI_TEMPLATES","CLI_COMMAND_INVENTORY"]
];
const pathOf = id => "read/" + id + ".html";
const escape = value => value.replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;").replaceAll(">","&gt;");
export function guideIndex(publicDocs) {
  const link = id => {
    if (publicDocs.includes(id)) return pathOf(id);
    if (id.split("#")[0] === "NATIVE_SKILLS") return repo + "/blob/main/docs/" + id.replace("NATIVE_SKILLS","NATIVE_SKILLS.md");
    throw new Error("Not a public guide: " + id);
  };
  const tasks = jobs.map(([title,app,files],i) =>
    `<li><b aria-hidden="true">${i+1}</b><div><h2><a href="${link(app)}" data-app="${link(app)}" data-files="${link(files)}">${title}</a></h2></div></li>`).join("\n");
  const anchors = new Map([["START_HERE","first-recorded-action"], ["INSTALL","by-hand-development"]]);
  const list = publicDocs.map(id=>`${anchors.has(id) ? `<a id="${id}::${anchors.get(id)}" href="${link(id)}#${anchors.get(id)}">${anchors.get(id).replaceAll("-"," ")}</a>` : ""}<a id="${id}" href="${link(id)}">${id.replaceAll("_"," ")}</a>`).join("\n");
  const article = `<h1>What do you want to do?</h1><p class="sub">Choose a job. Follow it in the app or work with files and commands.</p>
<button hidden class="btn" id="o-mode">Show the same in files</button>
<ol class="o-steps">${tasks}</ol>
<p class="o-next-doc"><a href="../get.html">Get AMC</a> · <a href="../spec/index.html">Specification</a></p>`;
  return page("docs/index.html", "AMC docs", "Find a guide by what you want to do.", `
<div class="o-docs">
<div class="o-find" hidden><label class="glass">${ico("search",24)}<input type="search" placeholder="Search the documents" id="search-input" aria-label="Search documentation" autocomplete="off"></label><div class="search-results o-found" id="search-results"></div></div>
<details class="o-list" open><summary id="menu-toggle">All documents</summary><nav class="sidebar" id="sidebar" aria-label="Documents"><div id="sidebar-nav">${list}</div></nav></details>
<div id="content" class="main o-article paper"><div class="breadcrumbs" id="breadcrumbs"></div>
<div id="doc-content" class="doc-content"><article id="o-start">${article}</article></div></div>
<aside class="o-side"><p>Look it up</p><a href="getting-started.html">Getting started</a><a href="cli.html">All commands</a><a href="adapters.html">Adapters</a><a href="compliance.html">Frameworks</a><a href="methodology.html">Scoring</a></aside>
</div>`, `<meta http-equiv="Content-Security-Policy" content="img-src 'self' data:; frame-src 'none'; object-src 'none'">
<link rel="stylesheet" href="../look/guides.css">
<script defer src="vendor/marked.min.js"></script>
<script defer src="../look/guides.js"></script>
<script defer src="docs.js?v=17"></script>`, "../");
}

// Render the same allowlist as the in-browser reader. Raw HTML and images in
// Markdown cannot start requests. Never copy a referenced file into the site.
export function writeGuides(output, publicDocs, headings) {
  const published = new Set(publicDocs);
  for (const id of publicDocs) {
    const target = join(output,"docs",pathOf(id));
    const root = "../".repeat(2 + id.split("/").length - 1);
    const md = readFileSync(join(output,"docs/content",id+".md"),"utf8");
    const parser = new Marked({renderer: {
      html({text}) { return text.startsWith("<!--") ? "" : escape(text); },
      image({text}) { return escape(text); },
      link({href, tokens}) {
        const label = this.parser.parseInline(tokens);
        const url = new URL(href, "https://docs.invalid/docs/"+id+".md");
        if (!["https:", "http:", "mailto:"].includes(url.protocol)) return label;
        if (url.origin !== "https://docs.invalid") {
          if (url.hostname === "agentmaturity.co") return label;
          return `<a href="${escape(url.href)}">${label}</a>`;
        }
        const doc = decodeURIComponent(url.pathname.slice(6,-3));
        if (!url.pathname.startsWith("/docs/") || !url.pathname.endsWith(".md") || !published.has(doc)) return label;
        const path = posix.relative(posix.dirname(pathOf(id)),pathOf(doc));
        return `<a href="${escape(path + url.hash)}">${label}</a>`;
      }
    }});
    let first = true;
    const body = headings(parser.parse(md).replace(/<h1>([^]*?)<\/h1>/g, (tag,text) => {
      if (!first) return "<h2>"+text+"</h2>";
      first = false;
      return tag;
    }));
    const title = id.replaceAll("_"," ");
    mkdirSync(dirname(target),{recursive:true});
    writeFileSync(target,page("docs/"+pathOf(id), title, "An AMC guide from the project source.", `
<article class="o-article paper o-reader"><a href="${root}docs/">All documents</a> · <a href="${root}docs/#${id}">Search the guides</a>
${first ? "<h1>"+title+"</h1>" : ""}${body}</article>`,
      `<link rel="stylesheet" href="${root}look/guides.css">`,root));
  }
}
