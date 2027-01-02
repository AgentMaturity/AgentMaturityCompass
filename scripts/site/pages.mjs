import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { getPage, labels, oneMore } from "./get.mjs";
import { page } from "./frame.mjs";
const check = process.argv.includes("--check");
function save(file, html) {
  const path = "website/" + file;
  if (!check) writeFileSync(path, html);
  else if (readFileSync(path, "utf8") !== html) throw new Error("Run node scripts/site/pages.mjs to update " + file);
}
save("get.html", getPage());
if (!check) mkdirSync("website/install", { recursive:true });
for (const [file, root] of [["install.html",""], ["install/index.html","../"]]) {
  save(file, page(file, "Get AMC", "Open the installation guide.", `<section class="o-band"><h1>Get AMC</h1><a href="${root}get.html">Open the installation guide</a>
<p>Type <code>amc</code> to chat in the terminal. Type <code>amc menu</code> in your project folder for these choices.</p>
<ul>${labels.map(label => `<li>${label}</li>`).join("")}</ul><p>${oneMore}</p></section>`,
    `<meta http-equiv="refresh" content="0;url=${root}get.html">`,root).replace(`co/${file.replace(/index\.html$/,"")}"`, 'co/get.html"'));
}
import { openPage } from "./open.mjs";
save("open.html", await openPage());
import { guideIndex } from "./guides.mjs";
await import("../../website/docs/docs.js");
save("docs/index.html", guideIndex(globalThis.AMC_DOCS_BUILD_MANIFEST));
