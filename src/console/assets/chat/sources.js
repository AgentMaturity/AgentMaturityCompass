import { html } from "../look/html.js";

// Keep the same address restrictions as webEvidence. Titles never enter the Markdown reader.
export function pageOf(page) {
  if (typeof page?.url !== "string" || page.url.length > 2000 || !/^https?:\/\//i.test(page.url)
    || /[\s\\\p{Cc}\p{Cf}\p{Cs}]/u.test(page.url)) return null;
  try {
    const url = new URL(page.url);
    if (url.username || url.password || !url.hostname || url.href.length > 2000) return null;
    return { ...page, title: typeof page.title === "string" ? page.title : "", host: url.host };
  } catch { return null; }
}

const source = ({ title, url, host, n }) => html`<a href="${url}" target="_blank" rel="noreferrer noopener">
  <span>${n}. <bdi>${title?.trim() || url}</bdi></span><small>${host}</small></a>`;

function sources(web, pages) {
  const cited = pages.filter(p => p.cited), rest = pages.filter(p => !p.cited);
  const { company, searches, estimated, searchCostUsd, status, more } = web;
  return html`<section class="c-sources" aria-label="Web sources">
    ${status === "unused" ? html`<p>No search was needed.</p>` : html`
      <p><strong>${web.label}</strong></p><p>${web.notice}</p>
      ${cited.map(source)}
      ${rest.length > 0 && html`<details><summary>Show all (${pages.length})</summary>${rest.map(source)}</details>`}
      ${more > 0 && html`<p>AMC left ${more} more ${more === 1 ? "page" : "pages"} off this list.</p>`}`}
    <p class="pro">${company} · ${estimated && "Estimated "}${searches} ${searches === 1 ? "search" : "searches"} · $${searchCostUsd.toFixed(2)} for search</p>
  </section>`;
}

// The offsets refer to Unicode code points in separate assistant blocks, before joining or formatting.
function marked(text, marks, render) {
  const points = Array.from(text), parts = [];
  let from = 0;
  for (const [end, links] of [...marks].sort(([a], [b]) => a - b)) {
    if (end > points.length) continue;
    const before = points.slice(from, end).join("");
    if (before) parts.push(render(before));
    for (const { url, host, n } of links) {
      parts.push(html`<sup><a href="${url}" target="_blank" rel="noreferrer noopener" aria-label="Source ${n}, ${host}">${n}</a></sup>`);
    }
    from = end;
  }
  if (from < points.length) parts.push(render(points.slice(from).join("")));
  return html`<div class="c-cited">${parts}</div>`;
}

export function webAnswer({ web, blocks, say }, render) {
  if (!Array.isArray(web.pages) || !Number.isFinite(web.searchCostUsd) || !Number.isSafeInteger(web.searches)) return render(say);
  const pages = (web.status === "unused" ? [] : web.pages).map(pageOf).filter(Boolean).sort((a, b) => Number(b.cited) - Number(a.cited))
    .map((p, i) => ({ ...p, n: i + 1 }));
  const marks = new Map();
  for (const page of pages) {
    if (!page.cited || !Array.isArray(page.citations)) continue;
    for (const citation of page.citations) {
      const { block, start, end } = citation ?? {};
      if (!Number.isSafeInteger(block) || !blocks?.[block] || !Number.isSafeInteger(start) || start < 0
        || !Number.isSafeInteger(end) || end < start) continue;
      if (!marks.has(block)) marks.set(block, new Map());
      const at = marks.get(block);
      if (!at.has(end)) at.set(end, new Set());
      at.get(end).add(page);
    }
  }
  const body = marks.size ? blocks.map((text, i) => marks.has(i) ? marked(text, marks.get(i), render) : render(text)) : render(say);
  return html`${body}${sources(web, pages)}`;
}
