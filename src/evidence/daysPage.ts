/** The summary of some days as one page (docs/EVIDENCE_SUMMARY.md). It loads nothing and runs nothing, so a person can open it anywhere. */
import { amcVersion } from "../version.js";
import type { DaysSummary, SummaryPart } from "./daysSummary.js";

const text = (value: string): string => value.replace(/[&<>"']/g, one => `&#${one.charCodeAt(0)};`);
const time = (at: number): string => new Date(at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
const day = (iso: string): string => new Date(`${iso}T12:00:00`).toLocaleDateString("en-GB", { dateStyle: "long" });
const table = (heads: readonly string[], rows: readonly (readonly string[])[]): string => `<table><thead><tr>${heads.map(head => `<th scope="col">${text(head)}</th>`).join("")}</tr></thead><tbody>${
  rows.map(row => `<tr>${row.map(cell => `<td>${text(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
const section = (title: string, inside: string): string => `<section><h2>${text(title)}</h2>${inside}</section>`;
const line = (words: string): string => `<p>${text(words)}</p>`;

const FROM: Readonly<Record<string, string>> = { checked: "Checked by an outsider", seen: "Recorded by AMC", told: "Another program said so", said: "A person said so", made: "Made-up data" };
function part(title: string, { lines, more }: SummaryPart, none: string): string {
  if (lines.length === 0) return section(title, line(none));
  return section(title, `${table(["When", "What", "Who", "How AMC knows it", "Fingerprint"], lines.map(one => [time(one.at), `${one.sentence}${one.agentName === null ? "" : ` (${one.agentName})`}`,
    one.who ?? "", one.fits ? FROM[one.strength] ?? "Not checked" : "Did not pass the check. Do not rely on it.", one.fingerprint.slice(0, 16)]))}${more > 0 ? line(`And ${more} more. Choose fewer days to see them.`) : ""}`);
}

const STYLE = `:root{color-scheme:light}body{margin:48px auto;max-width:960px;padding:0 24px;font:16px/1.5 system-ui,sans-serif;color:#0a100c;background:#fff}
h1{font-size:34px;line-height:1.15;margin:0}h2{font-size:22px;margin:40px 0 8px}p{margin:8px 0;max-width:70ch}table{border-collapse:collapse;width:100%;margin-top:12px;font-size:14px}
th,td{text-align:left;vertical-align:top;padding:8px 14px 8px 0;border-bottom:1px solid #cfd8d2;overflow-wrap:anywhere}th{color:#46524b;font-weight:600}td:last-child{font-variant-numeric:tabular-nums}
@media print{body{margin:0}tr{break-inside:avoid}}`;

export function daysPage(summary: DaysSummary): string {
  const { from, to, madeAt, counts, decided, refused, changed, settings, settingsUnread, went } = summary, lines = [decided, refused, changed].flatMap(one => one.lines), bad = lines.filter(({ fits }) => !fits).length;
  const days = from === to ? day(from) : `${day(from)} to ${day(to)}`, zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const check = lines.length === 0 ? "No single record stands below, so there was none to check."
    : bad === 0 ? `When AMC made this page, it checked the signature of each of the ${lines.length} records below. All fit.`
      : `When AMC made this page, it checked the signature of each of the ${lines.length} records below. ${bad} ${bad === 1 ? "does" : "do"} not fit.`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>What happened, ${text(days)}</title><style>${STYLE}</style></head><body><main>
<h1>What happened, ${text(days)}</h1>${line(`Made by AMC ${amcVersion} on ${time(madeAt)}. All times are in the time zone ${zone}.`)}
${section("Can you rely on this page?", `${line(check)}${line("This page itself has no seal, so somebody could have changed it after AMC made it. To be sure, ask for a case file, or compare a fingerprint with the record in AMC.")}`)}
${section("In numbers", table(["What", "How many"], [["Records", String(counts.records)], ["Chats that began", String(counts.chats)], ["Questions to an AI", String(counts.questions)], ["Tools that agents used or asked for", String(counts.tools)],
    ["Requests and decisions", String(decided.lines.length + decided.more)], ["Refused", String(refused.lines.length + refused.more)]]))}
${part("Requests and decisions", decided, "Nobody asked for a decision or made one on these days.")}
${part("What AMC refused", refused, "No record of these days says that AMC refused something.")}
${settings.length === 0 ? "" : section("Settings that count for everybody", table(["When", "Setting", "From", "To", "Who"], settings.map(one => [time(one.at), one.title, one.from, `${one.to}${one.weaker ? " (less strict)" : ""}`, one.who ?? (one.through === "terminal" ? "In a terminal" : "")])))}
${settingsUnread > 0 ? section("Notes that AMC left out", line(`${settingsUnread} ${settingsUnread === 1 ? "note about a changed setting does" : "notes about changed settings do"} not pass the check, so AMC shows nothing of ${settingsUnread === 1 ? "it" : "them"}.`)) : ""}
${part("What else changed", changed, "Nothing else changed on these days.")}
${section("What went out", !went.known ? line("AMC could not check its records, so it does not say what went out.") : went.places.length === 0 ? line("No record of these days says that something went out.")
    : `${table(["Where to", "Sent", "Refused", "Last"], went.places.map(one => [one.place, String(one.times), String(one.refused), time(one.last)]))}${went.more > 0 ? line(`And ${went.more} more places.`) : ""}`)}
${section("What this page does not show", `${line("It holds no words of chats, no files and no keys.")}${line("It does not say if the work of an agent was right.")}${line("Programs beside AMC can do things that AMC does not see.")}`)}
</main></body></html>
`;
}
