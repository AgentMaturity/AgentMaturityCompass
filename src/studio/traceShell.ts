// The frame of the pages about traces. They show words that other programs wrote, so their rules about scripts are strict:
// two shared scripts run here, and no mark carries style="". One sets the look before the first paint. The other stops an
// answer while the person covers their names (look/cover.js), because these pages send with a fetch of their own.
// The bar is the one of look/frame.js, written by the server. Every address stays relative to the current workspace.
import { escapeReportHtml } from "../cli/reportRenderers.js";

const SHEETS = ["tokens", "base", "frame", "boxes", "parts/table", "parts/facts", "tool"];
/** The six places in the order of PLACES in console/assets/look/places.js. These pages belong to Evidence. */
const PLACES = [["home", "Home"], ["chat", "Chat"], ["fleet", "Agents"], ["approvals", "Approvals"], ["evidence", "Evidence"], ["integrations", "Connections"]];
const place = ([to, name]: string[]) => '<a href="console/' + to + '"' + (to === "evidence" ? ' aria-current="page"' : "") + ">" + name + "</a>";
const word = '<span class="word" role="img" aria-label="AMC"><svg width="17.9" height="19" viewBox="0 0 66 70" aria-hidden="true">'
  + '<path d="M33 0 0 70 33 57Z" fill="var(--ink)"/><path d="M33 0 66 70 33 57Z" fill="var(--brand)"/></svg><b aria-hidden="true">MC</b></span>';

export const traceHead = SHEETS.map(sheet => '<link rel="stylesheet" href="console/assets/look/' + sheet + '.css">').join("")
  + '<script src="console/assets/pageTransition.js"></script><script type="module" src="console/assets/traceCovered.js"></script>';
export const traceBody = '</head><body data-look="new" data-page="trace"><a class="skip" href="#main">Skip to main content</a>'
  + '<div class="world rise"><div class="sky" aria-hidden="true"></div><header class="top"><div class="brand"><a href="console/home" aria-label="AMC, home">' + word + "</a></div>"
  + '<nav class="nav glass" aria-label="Places">' + PLACES.map(place).join("") + "</nav>"
  + '<div class="top-end"><a class="btn" href="console/settings">Settings</a></div></header>'
  + '<main id="main" tabindex="-1"><div class="page"><a class="back" href="console/evidence">Back to Evidence</a>';
export const traceEnd = '</div></main><nav class="tabs" aria-label="Places">'
  + [...PLACES.slice(0, 4), ["toolbox", "More"]].map(place).join("") + "</nav></div></body></html>";

/** A table that scrolls in its own frame, on the ground that the tables of the console have. */
export const traceTable = (label: string, table: string) =>
  '<div class="table-wrap paper" tabindex="0" role="region" aria-label="' + label + '">' + table + "</div>";

/** A date field knows no zone. These pages take the one of the computer that runs AMC, and name it. */
export const traceZone = () => "Dates and times are in the time zone of the computer that runs AMC: " + escapeReportHtml(Intl.DateTimeFormat().resolvedOptions().timeZone) + ".";
export function dateField(label: string, name: string, ms: string | undefined, required = false): string {
  const at = ms && /^\d+$/.test(ms) ? new Date(Number(ms)) : undefined;
  // The clock of this computer, written the way a date field wants it: 2026-12-24T18:13, with seconds only when there are any.
  const here = at && at.getTime() < 253_370_000_000_000 ? new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 23).replace(/(:00)?\.000$/, "") : "";
  return "<label>" + label + ' <input type="datetime-local" step="any"' + (required ? " required" : "") + ' name="' + name + '" value="' + here + '"></label>';
}
/** What a date field sent, as the number that every other part of AMC uses. Older links carry that number already. */
export const momentOf = (value: string): string =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/.test(value) ? String(new Date(value).getTime()) : value;
/** A moment in world time, exact: 2026-12-24T17:13:05.000Z. A number that no calendar knows stays a number. */
export const exactTime = (ms: number) => Math.abs(ms) < 253_370_000_000_000 ? new Date(ms).toISOString() : String(ms);
/** The same for people: 2026-12-24 17:13 UTC. */
export const worldTime = (ms: number) => exactTime(ms).replace(/^(.{10})T(.{5}).*$/, "$1 $2 UTC");
