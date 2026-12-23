import { sitemap } from "./sitemap.mjs";
import { writeFileSync, readFileSync } from "node:fs";
import { appIcon,word } from "./mark.mjs";
import { page } from "./frame.mjs";

const save = (file, text) => {
  if (!process.argv.includes("--check")) writeFileSync(file,text);
  else if (readFileSync(file,"utf8") !== text) throw new Error("Regenerate " + file + " with node scripts/site/links.mjs");
};
save("website/404.html", page("404.html","Page not found","Find your way back to AMC.",`<section class="o-band o-missing">
<p class="mono">404</p><h1>This page could not be found.</h1>
<p>It may have moved, or the link may be wrong.</p>
<div class="actions"><a class="btn big go" href="/">Back to AMC</a>
<a class="btn big" href="/docs/">Find a guide</a><a class="btn big" href="/playground.html">Try the Playground</a></div>
</section>`,'<meta name="robots" content="noindex"><link rel="stylesheet" href="/brand.css">',"/"));
const icon = (size,ring) => appIcon(size,ring,"needle").replace("<svg ",'<svg xmlns="http://www.w3.org/2000/svg" ')+"\n";
save("website/look/needle.svg",icon(64,false));
save("website/look/icon.svg",icon(512,true));

const home = readFileSync("website/index.html","utf8");
const hall = home.match(/<div class="hall o-hall"[^]*?<\/section>/)[0].replace("</section>","");
save("scripts/brand/og-card.html",`<!doctype html>
<html lang="en" data-theme="dark"><head><meta charset="utf-8">
<title>Agent Maturity Compass</title>
<link rel="stylesheet" href="../../website/look/tokens.css">
<link rel="stylesheet" href="../../website/look/base.css">
<link rel="stylesheet" href="../../website/look/outside.css">
<style>
body{width:1200px;height:630px;padding:54px 62px;overflow:hidden;background:radial-gradient(680px 480px at 76% 76%,var(--light-1),var(--rise-2) 45%,transparent),var(--ground)}
h1{position:relative;z-index:4;font:500 88px/1 var(--font);letter-spacing:-.05em;margin-top:42px}
.o-hall{--hh:404px;--hs:.94;position:absolute;bottom:0;left:50%;width:460px}
footer{position:absolute;bottom:54px;font:500 23px var(--mono);color:var(--lume)}
</style></head><body class="o-world">
${word(36)}<h1>Put AI agents to work.<br>Keep the evidence.</h1>
${hall}
<footer>agentmaturity.co</footer>
</body></html>
`);
save("website/sitemap.xml", sitemap("website"));
