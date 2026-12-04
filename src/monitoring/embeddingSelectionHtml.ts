import type { embeddingCohort } from "./embeddingCohorts.js";

const escapeText = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      }[c]!)
  );

/** Plot, keyboard links and table are drawn from the exact same exported selection. */
export function embeddingSelectionHtml(
  selection: ReturnType<typeof embeddingCohort>
): string {
  const rows = [selection.anchor, ...selection.neighbors];
  const scale = (axis: number, range: number, reverse: boolean) => {
    const coords = rows.map((r) => r.coordinates[axis]!);
    const low = Math.min(...coords),
      high = Math.max(...coords);
    return (v: number) => {
      const fraction = low === high ? 0.5 : (v - low) / (high - low);
      return (16 + (reverse ? 1 - fraction : fraction) * range).toFixed(2);
    };
  };
  const x = scale(0, 600, false),
    y = scale(1, 300, true);
  const points = rows
    .map(
      (row, i) =>
        '<a href="#row-' +
        i +
        '" aria-label="' +
        escapeText(row.id) +
        '"><title>' +
        escapeText(row.id) +
        '</title><circle cx="' +
        x(row.coordinates[0]!) +
        '" cy="' +
        y(row.coordinates[1]!) +
        '" r="' +
        (i === 0 ? "7" : "4") +
        '" fill="' +
        (i === 0 ? "#b33f12" : "#215571") +
        '"/></a>'
    )
    .join("\n");
  const table = rows
    .map(
      (row, i) =>
        '<tr id="row-' +
        i +
        '" tabindex="-1"><th scope="row">' +
        escapeText(row.id) +
        "</th><td>" +
        (i === 0 ? "Anchor" : String(i)) +
        "</td><td>" +
        row.originalDistance +
        "</td><td>" +
        row.coordinates.map(String).join(", ") +
        "</td><td>" +
        escapeText(row.explanationStatus) +
        "</td></tr>"
    )
    .join("\n");
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    "<title>Embedding neighbors</title><style>body{font:16px system-ui;max-width:66rem;margin:2rem auto;padding:0 1rem;color:#172b37}" +
    "table{border-collapse:collapse;width:100%}th,td{padding:.5rem;text-align:left;border-bottom:1px solid #ccd4d8}" +
    "svg{display:block;width:min(100%,48rem);background:#f2f5f6}tr:target{outline:2px solid #ab481c}code{overflow-wrap:anywhere}</style>" +
    "<main><h1>Embedding neighbors</h1><p>" +
    escapeText(selection.project) +
    " · " +
    escapeText(selection.model) +
    " · " +
    escapeText(selection.version) +
    "</p><p>Seed " +
    selection.seed +
    ". Original-space distances determine the order.</p>" +
    '<a href="#selection">Skip to selection table</a><svg role="group" aria-label="Projected example positions" viewBox="0 0 632 332">' +
    points +
    '</svg><h2 id="selection" tabindex="-1">Selected examples</h2><table><thead><tr><th>Example</th><th>Rank</th>' +
    "<th>Original distance</th><th>Display coordinates</th><th>Explanation</th></tr></thead><tbody>" +
    table +
    "</tbody></table><p>Membership digest <code>" +
    escapeText(selection.membershipDigest) +
    "</code></p></main></html>\n"
  );
}
