// The older pages still own their articles and interactive tools. Replace only the site chrome.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { frame } from "./frame.mjs";
const check = process.argv.includes("--check");
for (const file of readdirSync("website", {recursive:true})) {
  if (!file.endsWith(".html") || /^(?:station-|verify\/|install\/)/.test(file) ||
      ["404.html","get.html","install.html","open.html","docs/index.html"].includes(file)) continue;
  const root = file.includes("/") ? "../" : "";
  const { head, top, foot } = frame(file, root);
  const path = "website/" + file;
  const source = readFileSync(path,"utf8");
  const assets = `<!-- site-head -->\n${head}\n<link rel="stylesheet" href="${root}look/reading.css">\n<!-- /site-head -->`;
  let html = source;
  if (file === "index.html") {
    html = html.replace(/<header class="o-top">[^]*?<\/header>/,()=>top)
      .replace(/<footer class="o-foot"[^]*?<\/footer>/,()=>foot);
  } else if (!source.includes("<!-- site-head -->")) {
    html = html.replace(/<script[^>]+src="https:\/\/plausible[^]*?<\/script>/g,"")
      .replace("</head>",assets + "\n</head>")
      .replace("<body>",'<body class="o-world reading">')
      .replace(/<div class="topbar">[^]*?<\/nav>\s*<\/div>/, "")
      .replace(/<nav(?: class="(?:nav(?: scrolled)?|comparison-topbar|editorial-topbar)"| aria-label="Site"|>)[^]*?<\/nav>/,"")
      .replace(/<div class="nav(?:-mobile)?"[^>]*>[^]*?<\/div>/,"")
      .replace(/<a [^>]*class="back-link"[^>]*>.*?<\/a>/,"")
      .replace(/<header class="playground-topbar">[^]*?<\/header>/,"")
      .replace(/<footer\b[^]*?<\/footer>/,"")
      .replace(/(<a [^>]*class="skip-link"[^>]*>.*?<\/a>)/,`$1\n${top}`)
      .replace("</body>",foot + "\n</body>")
      .replaceAll(/href="(?:index\.html|\.\/)#install"/g,'href="get.html"')
      .replaceAll(/href="\.\.\/(?:index\.html)#install"/g,'href="../get.html"');
    if (file === "blog.html") {
      let first = true;
      html = html.replace(/<h1>([^]*?)<\/h1>/g,(tag,text)=>{
        if (!first) return `<h2>${text}</h2>`;
        first = false;
        return tag;
      });
    }
    if (file === "demo.html") html = html.replace(/(<main [^>]*>)/,'$1\n<h1>AMC terminal demo</h1>');
    if (file === "lite.html") html = html.replace("</head>",'<meta http-equiv="refresh" content="0;url=index.html">\n</head>');
  } else {
    html = html.replace(/<!-- site-head -->[^]*?<!-- \/site-head -->/,()=>assets)
      .replace(/<header class="o-top">[^]*?<\/header>/,()=>top)
      .replace(/<footer class="o-foot"[^]*?<\/footer>/,()=>foot);
  }
  if (!html.includes(top) || !html.includes(foot) || !html.includes("<main")) throw new Error("Check the frame in " + file);
  if (file === "blog.html") {
    html = html.replace(/<div class="blog-card" onclick="showArticle\('([^']+)'\)">([^]*?)<span class="read-more">Read article →<\/span>/g,
      (_,id,copy) => `<div class="blog-card">${copy}<a href="#${id}" class="read-more" onclick="event.preventDefault();showArticle('${id}')">Read article →</a>`)
      .replace(/<div class="article" id="article-([^"]+)">\s*<a/g, (_,id) => `<div class="article" id="article-${id}"><span id="${id}"></span>\n    <a`)
      .replace("function showArticle(id) {\n  document.", "function showArticle(id) {\n  if (!document.getElementById('article-' + id)) return;\n  document.");
  }
  html = html.replace(/[ \t]+$/gm, "");
  if (!check) writeFileSync(path,html);
  else if (html !== source) throw new Error("Run node scripts/site/frame-pages.mjs for " + file);
}
