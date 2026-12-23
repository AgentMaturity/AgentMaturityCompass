import { readdirSync } from "node:fs";

export function sitemap(root) {
  const files = readdirSync(root,{recursive:true}).filter(file =>
  file.endsWith(".html") && !file.startsWith("api/") && !["404.html","lite.html","install.html","install/index.html","verify/score-check.html"].includes(file));
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${files.map(file => file.replace(/(^|\/)index\.html$/, "$1")).sort().map(path=>`  <url><loc>https://agentmaturity.co/${path}</loc></url>`).join("\n")}
</urlset>
`;
}
