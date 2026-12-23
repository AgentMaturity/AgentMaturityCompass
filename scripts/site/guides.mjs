import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { Marked } from "marked";
import { page, repo } from "./frame.mjs";
import { ico } from "./icons.mjs";

const jobs = [
  ["Ask your first question","START_HERE","NATIVE_AGENT_WORKFLOW"],
  ["Chat with your ChatGPT plan","SIGN_IN_WITH_CLAUDE_OR_CHATGPT","SIGN_IN_WITH_CLAUDE_OR_CHATGPT"],
  ["Connect an AI","CONNECT","CONNECTORS"],
  ["Bring skills from Claude Code or Codex","NATIVE_SKILLS#importing-from-claude-code-or-codex","NATIVE_SKILLS#importing-from-claude-code-or-codex"],
  ["Write a skill","NATIVE_SKILLS","NATIVE_SKILLS"],
  ["Give an agent its first job","A4_FORGE","GETTING_STARTED"],
  ["Decide what needs approval","APPROVALS","DUAL_CONTROL_APPROVALS"],
  ["Read a record","EVIDENCE_TRUST","EVIDENCE_TRUST"],
  ["Check it in your pipeline","CI_TEMPLATES","CLI_COMMAND_INVENTORY"]
];
const pathOf = id => "read/" + id + ".html";
const escape = value => value.replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;").replaceAll(">","&gt;");
// Keep acronyms, product names and inline commands intact when converting title case.
const names = new Set("Act AgentKit Claude Codex Forge Gemini Graphify Hermes Merkle Node Promptfoo Python Rekor Studio Ubuntu Windows".split(" "));
function sentenceCase(text) {
  if (/^[A-Z ]+$/.test(text)) {
    text = text.replace(/\b[A-Z]{5,}\b/g, word => word[0] + word.slice(1).toLowerCase());
  }
  return text.replace(/`[^`]+`|Claude Code|\b[A-Z][a-z]+\b/g, (word, index) =>
    index === 0 || word.startsWith("`") || word === "Claude Code" || names.has(word) ? word : word.toLowerCase()).replaceAll("`", "");
}
const markdown = new Marked();
function guideTitle(id) {
  const text = readFileSync(join("docs", id + ".md"), "utf8");
  const heading = markdown.lexer(text).find(token => token.type === "heading");
  if (!heading) throw new Error("Missing guide heading in " + id);
  return sentenceCase(heading.text.replace(/^[\w-]+\.md\s+—\s+/, ""));
}

export function guideIndex({ publicDocs, categories }) {
  const link = id => {
    if (publicDocs.includes(id)) return pathOf(id);
    if (id.split("#")[0] === "NATIVE_SKILLS") return repo + "/blob/main/docs/" + id.replace("NATIVE_SKILLS","NATIVE_SKILLS.md");
    throw new Error("Not a public guide: " + id);
  };
  const tasks = jobs.map(([title,app,files],i) =>
    `<li><b aria-hidden="true">${i+1}</b><div><h2><a href="${link(app)}" data-app="${link(app)}" data-files="${link(files)}">${title}</a></h2></div></li>`).join("\n");
  const anchors = new Map([["START_HERE","first-recorded-action"], ["INSTALL","by-hand-development"]]);
  const list = categories.map(({name, docs}, index) => {
    const links = docs.map(id => {
      const anchor = anchors.get(id);
      const alias = anchor ? `<a id="${id}::${anchor}" href="${link(id)}#${anchor}" class="guide-section-link">${anchor[0].toUpperCase() + anchor.slice(1).replaceAll("-"," ")}</a>` : "";
      return `${alias}<a id="${id}" data-doc="${id}" href="${link(id)}">${escape(guideTitle(id))}</a>`;
    });
    return `<details class="sidebar-section"${index ? "" : " open"}><summary><h3>${escape(sentenceCase(name))} <span class="sidebar-count">${docs.length}</span></h3></summary>
${links.join("\n")}</details>`;
  }).join("\n");
  const article = `<h1>What do you want to do?</h1><p class="sub">New to AMC? <a href="${link("START_HERE")}">Start here</a>. Follow a guide in the app or switch to files and commands.</p>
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
    const title = escape(guideTitle(id));
    mkdirSync(dirname(target),{recursive:true});
    writeFileSync(target,page("docs/"+pathOf(id), title, "An AMC guide from the project source.", `
<article class="o-article paper o-reader"><a href="${root}docs/">All documents</a> · <a href="${root}docs/#${id}">Search the guides</a>
${first ? "<h1>"+title+"</h1>" : ""}${body}</article>`,
      `<link rel="stylesheet" href="${root}look/guides.css">`,root));
  }
}
