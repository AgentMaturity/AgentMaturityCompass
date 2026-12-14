import { esc } from "./a4Html.js";

const regions = {
  BR: "Brazil", CN: "China", EU: "European Union", IN: "India", JP: "Japan", KR: "South Korea",
  SG: "Singapore", UK: "United Kingdom", US: "United States · federal", "US-CA": "US · California",
  "US-CO": "US · Colorado", "US-IL": "US · Illinois", "US-NY": "US · New York State",
  "US-NYC": "US · New York City", "US-OH": "US · Ohio", "US-TX": "US · Texas", "US-UT": "US · Utah"
};
const status = {
  "in-force": "In force", "partially-applicable": "Applies in stages",
  "enacted-not-yet-applicable": "Adopted, applies later", published: "Published",
  proposed: "Proposal", superseded: "Replaced"
};
const region = id => regions[id] || id;

function sourceLink(source) {
  let url;
  try { url = new URL(source.url); } catch { return ""; }
  if (url.protocol !== "https:" || url.hostname !== source.host || url.username || url.password || url.port) return "";
  return `<li><a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${esc(source.title)}</a>
    <span>${esc(source.publisher)} · ${esc(url.hostname)}</span>
    <span>${source.fetched ? "Read" : "Could not read"} on ${esc(source.retrievedAt.slice(0, 10))}</span></li>`;
}

function entry(item) {
  const state = item.withdrawn ? "Withdrawn" : status[item.status] || "Check status";
  const quality = item.stale ? "Review overdue" : item.verified ? "Listed facts checked" : "Needs review";
  const links = item.sources.map(sourceLink).join("");
  return `<details data-entry="${esc(item.id)}"><summary>${esc(item.instrument)}
    <span>${esc(region(item.jurisdiction))} · ${esc(state)}${item.bindingForce === "voluntary" ? " · Voluntary" : ""}</span>
    <span>${quality} · Last reviewed ${esc(item.lastReviewed)}</span></summary>
    ${links ? `<ul>${links}</ul>` : "<p>No official link available. Ask a qualified reviewer.</p>"}</details>`;
}

// This view is local. Browsing a jurisdiction never changes the brief or its market selection.
export function mountSources(panel, packId, directory) {
  if (!panel || !directory?.length) return;
  const names = [...new Set(directory.map(item => item.jurisdiction))].sort((a, b) => region(a).localeCompare(region(b), "en"));
  panel.innerHTML = `<summary>Find official sources</summary>
    <p>Choose a title to see the original documents. Links open another site. This list has gaps. Ask a qualified reviewer which rules apply to your work.</p>
    <label for="trialSourceArea">Browse official sources</label>
    <select id="trialSourceArea"><option value="">Linked to this pack</option>
      <optgroup label="Across the register">${names.map(id => `<option value="${esc(id)}">${esc(region(id))}</option>`).join("")}</optgroup></select>
    <div id="trialSourceResults"></div>`;
  const select = panel.querySelector("select");
  const render = () => {
    const matches = directory.filter(item => select.value ? item.jurisdiction === select.value : item.packIds.includes(packId));
    const group = (linked, heading) => {
      const rows = matches.filter(item => item.packIds.includes(packId) === linked);
      if (!rows.length) return "";
      return `<h3>${heading} (${rows.length})</h3>${rows.map(entry).join("")}`;
    };
    panel.querySelector("#trialSourceResults").innerHTML =
      `<span role="status">${matches.length} ${matches.length === 1 ? "title" : "titles"} shown. Browsing leaves your project unchanged.</span>` +
      group(true, "Linked to this pack") + group(false, "Wider register · no direct pack link");
  };
  select.addEventListener("change", render);
  render();
  panel.hidden = false;
}
