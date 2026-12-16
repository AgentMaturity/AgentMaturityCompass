import { mountUpdates } from "./a4Updates.js";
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

const prompts = {
  education: "Who checks the draft before it affects a learner’s record or access to support?",
  environment: "Who can check the original measurements or records before a claim goes public?",
  health: "Who checks the source record and keeps care decisions with qualified people?",
  wealth: "Who checks the original figures before anyone acts on a payment or account?",
  technology: "Who approves access and checks a change before it reaches real users?",
  mobility: "Who can pause an unsafe action and take control before people are affected?",
  governance: "Who reviews a decision that affects someone’s rights, and how can they challenge it?"
};

function checklist(pack) {
  return `<ol class="review-questions">
    <li>What is the smallest set of information this job needs? What must stay private?</li>
    <li><strong data-station-question>${esc(prompts[pack.stationId] ?? "Who checks the draft before anyone acts?")}</strong></li>
    <li>Which rules apply where you work and where people are affected? What is missing from the source list?</li>
    <li>Who can stop the agent if it gives a wrong answer or goes beyond its job? Test that with a made-up example.</li>
    <li>Which receipts will you keep, who can read them and when will you review them again?</li>
  </ol>`;
}

const utcDay = () => new Date().toISOString().slice(0, 10);

function flags(item, links, date) {
  const missing = item.sourceUnavailable || !links.length || links.some(link => !link) || item.sources.some(source => !source.fetched);
  const overdue = item.stale || !item.reviewThrough || date < item.lastReviewed || date > item.reviewThrough;
  const labels = [overdue && "Review overdue", !item.verified && "Needs review", missing && "Source unavailable"].filter(Boolean);
  return labels.length ? labels.join(" · ") : "Listed facts checked";
}

function entry(item, print, date) {
  const state = item.withdrawn ? "Withdrawn" : status[item.status] || "Check status";
  const links = item.sources.map(sourceLink);
  const name = print ? "article" : "details", heading = print ? "h4" : "summary";
  return `<${name} data-entry="${esc(item.id)}"><${heading}>${esc(item.instrument)}
    <span>${esc(region(item.jurisdiction))} · ${esc(state)}${item.bindingForce === "voluntary" ? " · Voluntary" : ""}</span>
    <span>${flags(item, links, date)} · Last reviewed ${esc(item.lastReviewed)}</span></${heading}>
    ${item.reviewQuestion ? `<p data-source-question><strong>Ask your reviewer</strong> ${esc(item.reviewQuestion)}</p>` : ""}
    ${links.some(Boolean) ? `<ul>${links.join("")}</ul>` : "<p>No official link available. Ask a qualified reviewer.</p>"}</${name}>`;
}

// The same selection and review labels appear on the screen and the saved page.
function sourceList(pack, directory, place, date, print = false) {
  const linked = [], wider = [];
  for (const item of directory) {
    if (place && item.jurisdiction !== place) continue;
    if (item.packIds.includes(pack.id)) linked.push(item);
    else if (place) wider.push(item);
  }
  const count = linked.length + wider.length;
  const group = (rows, heading) => rows.length ?
    `<h3>${heading} (${rows.length})</h3>${rows.map(row => entry(row, print, date)).join("")}` : "";
  const message = !count ? "No titles found. Ask a reviewer for sources." : !linked.length ?
    "No direct pack link here. Ask a reviewer which rules apply." : `${count} ${count === 1 ? "title" : "titles"} shown.`;
  return `<span role="status">${message}${print ? "" : " Browsing leaves your project unchanged."}</span>` +
    group(linked, "Linked to this pack") + group(wider, "Wider register · no direct pack link");
}

const caution = "This list has gaps. Ask a qualified reviewer which rules apply to your work. Status reflects the last review.";

const sheetStyle = `
  :root { color-scheme: light }
  * { box-sizing: border-box }
  body { margin: 0 auto; padding: clamp(16px, 5vw, 48px); max-width: 820px; font: 16px/1.52 system-ui, sans-serif; color: CanvasText; overflow-wrap: anywhere }
  h1,h2,h3,h4 { line-height: 1.2; break-after: avoid; margin-bottom: .5em }
  h1 { font-size: clamp(26px, 6vw, 38px) }
  h4 span,li span { display: block; font-size: .88em; font-weight: 400; margin-top: 4px; line-height: 1.42 }
  p { margin: .55em 0 }
  header { border-top: 5px solid CanvasText; padding-top: 6px }
  a { color: LinkText; text-decoration-thickness: 1px; text-underline-offset: 3px }
  ol,ul { padding-left: 1.45em }
  li { margin-bottom: .85em; break-inside: avoid }
  code { font: 12px/1.3 monospace; display: block }
  article,footer { border-top: 1px solid GrayText; margin-top: 1.2em }
  h3 { color: CanvasText }
  .review-questions li { padding-bottom: 1.5em; border-bottom: 1px solid GrayText }
  @media print {
    body { padding: 0; font-size: 10pt; max-width: none; line-height: 1.35 }
    h1 { font-size: 21pt }
    section { break-before: page }
    a::after { content: " (" attr(href) ")"; font-size: 8pt; color: CanvasText }
    code { font-size: 8pt }
  }
`;

// Only catalog data belongs in this unsigned worksheet. No form input, project or task history.
export function reviewSheet(pack, directory, place, date = utcDay()) {
  const scope = place ? region(place) : "All locations linked to this pack";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${esc(pack.name)} · AMC review sheet</title><style>${sheetStyle}</style></head>
    <body><main><header><p>AMC · Unsigned worksheet · ${esc(date)} UTC</p>
    <h1>${esc(pack.name)}</h1><p>${esc(scope)} · ${esc(pack.stationId)} · ${esc(pack.contentStatus || "experimental")} pack</p>
    <p>Use this page to plan a review. It grants no permission and gives no legal or safety assurance.</p></header>
    <h2>Start with the example</h2>
    <p><strong>Job</strong> · ${esc(pack.task)}</p><p><strong>Limit</strong> · ${esc(pack.never)}</p>
    <p><strong>Made-up input</strong> · ${esc(pack.example)}</p><p><strong>Expected result</strong> · ${esc(pack.check)}</p>
    <h2>Questions for the reviewer</h2>${checklist(pack)}
    <p>Reviewer ______________________ &nbsp; Next review ______________________</p>
    <footer><p>Pack ${esc(pack.id)} · ${esc(pack.version ?? "Version unavailable")} · SHA-256 of the pack</p>
    <code>${esc(pack.digest)}</code><small>This file contains the starter example. Check your changes separately.</small></footer>
    <section><h2>Sources to check</h2><p>${esc(scope)} · ${esc(date)} UTC</p>
    <p>${caution} Links open another site.</p>${sourceList(pack, directory, place, date, true)}</section>
    </main></body></html>`;
}

// Studio's Mac save panel rejects HTML blobs. Use the same escaped catalog-only page
// for the text copy so that filters, source warnings and review dates cannot diverge.
function textCopy(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const rows = template.content.querySelectorAll("h1,h2,h3,h4,p,li,code,small,[role=status]");
  let number = 0;
  return Array.from(rows, row => {
    for (const a of row.querySelectorAll("a")) a.append(" · " + a.getAttribute("href"));
    for (const span of row.querySelectorAll("span")) span.prepend(" · ");
    const label = row.textContent.trim().replace(/\s+/g, " ");
    if (row.matches("ol > li")) return ++number + ". " + label + "\n\n_______________________________________________";
    return row.matches("ul > li") ? "- " + label : label;
  }).join("\n\n") + "\n";
}

// Browsing a jurisdiction never changes the brief or its market selection.
export function mountSources(panel, pack, directory, saveFile, read, check) {
  if (!panel || !pack?.id || !Array.isArray(directory)) return;
  const names = [...new Set(directory.map(item => item.jurisdiction))].sort((a, b) => region(a).localeCompare(region(b), "en"));
  panel.innerHTML = `<summary>Find official sources</summary>
    <p>${caution}</p>
    <details id="trialUpdates"><summary>Check for publisher updates</summary>
      <p id="trialScope">Across all packs, AMC can check six public feeds in the EU, UK and US. The publishers can see your server’s network address. Your draft and keys stay here.</p>
      <p role="status" aria-live="polite"></p>
      <button type="button" class="secondary" aria-describedby="trialScope" hidden>Load saved checks</button>
      <div data-readings></div>
    </details>
    <label for="trialSourceArea">Browse official sources</label>
    <select id="trialSourceArea"><option value="">Linked to this pack</option>
      <optgroup label="Across the register">${names.map(id => `<option value="${esc(id)}">${esc(region(id))}</option>`).join("")}</optgroup></select>
    <details class="review-list"><summary>What should I ask a reviewer?</summary>${checklist(pack)}</details>
    <button type="button" id="trialSourceSave" aria-describedby="trialSheetContents">Save review sheet</button>
    <p id="trialSheetContents">Save the starter example, the checklist and a question for each source shown below. Your edits stay out of the file. Links open another site.</p>
    <div id="trialSourceResults"></div>`;
  mountUpdates(panel.querySelector("#trialUpdates"), read, check);
  const select = panel.querySelector("select");
  let shownOn;
  const render = () => {
    shownOn = utcDay();
    panel.querySelector("#trialSourceResults").innerHTML = sourceList(pack, directory, select.value, shownOn);
  };
  panel.ontoggle = () => { if (panel.open && shownOn !== utcDay()) render(); };
  select.addEventListener("change", render);
  panel.querySelector("#trialSourceSave").addEventListener("click", () => {
    const name = [pack.id, select.value || "linked"].join("-").replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
    if (shownOn !== utcDay()) render();
    const sheet = reviewSheet(pack, directory, select.value, shownOn);
    if (navigator.userAgent.includes("AMCStudio/1")) {
      saveFile(textCopy(sheet), `amc-review-${name}.txt`, "text/plain;charset=utf-8");
    } else {
      saveFile(sheet, `amc-review-${name}.html`, "text/html;charset=utf-8");
    }
  });
  render();
  panel.hidden = false;
}
