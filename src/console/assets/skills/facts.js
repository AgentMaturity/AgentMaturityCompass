import { count, when } from "../connections/facts.js";

const order = ["waiting", "changed", "ready", "refused"];
export const labels = { ready: "Ready", waiting: "Waits for your reading", changed: "Stopped", refused: "Out of use" };
export const ordered = list => [...list].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
/** What a word and the filters leave. "Stopped" holds what a person stopped, what changed, and what AMC cannot use. */
export const among = (list, { find = "", kind = "all", from = "" }) => {
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter(k => (kind === "all" || (kind === "stopped" ? ["changed", "refused"].includes(k.state) : k.state === kind)) && (!from || k.from === from)
    && words.every(word => `${k.name} ${titleOf(k.name)} ${k.about} ${k.from}`.toLowerCase().includes(word)));
};
export const tone = card => card.state === "ready" ? "" : card.state === "waiting" ? "wait" : "stop";
export const titleOf = name => name.replace(/[-_]+/g, " ").trim().replace(/^./, c => c.toUpperCase()) || name;
export const skillLink = card => "./skills?skill=" + encodeURIComponent(card.name) + (card.digest ? "&digest=" + encodeURIComponent(card.digest) : "");
export const editLink = card => "./skills?" + new URLSearchParams({ edit: card.name, digest: card.digest });
export const detailPath = (name, digest) => "skills/" + encodeURIComponent(name) + (digest ? "?digest=" + encodeURIComponent(digest) : "");

const DOES = { follows: "AMC follows this", shows: "AMC shows this and does not follow it", not: "AMC does not do this", unknown: "AMC does not know this line" };
/** The lines at the top of its file, for the table under Pro. */
export const topRows = top => top.map(({ name, value, does }) => [name, `${value || "(empty)"} · ${DOES[does]}.`]);

export function heading(list) {
  const total = state => list.filter(k => k.state === state).length;
  const ready = total("ready"), wait = total("waiting"), stop = total("changed");
  const title = ready ? count(ready, "skill") + (ready === 1 ? " is ready." : " are ready.") :
    wait || stop ? "Skills." : list.length ? "No skill is in use." : "No skills yet.";
  const n = number => count(number, "skill").split(" ")[0];
  if (wait) return { title, next: n(wait) + (wait === 1 ? " waits" : " wait") + " for your reading.",
    action: wait === 1 ? "Read it now" : "Read the first one" };
  if (stop) return { title, next: n(stop) + (stop === 1 ? " was" : " were") + " stopped.", action: "Read the new text" };
  if (list.length && !ready) return { title, next: "See why, or write one.", action: "See why" };
  return { title, next: ready ? list.some(k => k.start) ? "Type / in a chat to use one." : "See how they work."
    : "Keep a good answer as a skill.", action: "Open a chat" };
}

export function accepted(card, user, now) {
  if (!card.acceptedBy) return "";
  const who = card.acceptedUser && card.acceptedUser === user ? "You accepted it" :
    card.acceptedBy === "a person in the terminal" ? "Accepted in the terminal" : "Accepted by " + card.acceptedBy;
  return who + (card.fromList ? " from the list" : "") + (card.acceptedAt ? " on " + when(card.acceptedAt, now, true) : "") + ".";
}

export function addresses(info) {
  if (!info) return ["AMC could not check the addresses."];
  const rows = [...info.web, ...info.mail].map(a => (a.new ? "New address · " : "") + a.address);
  if (!rows.length) rows.push("AMC saw no web or email addresses.");
  if (info.more) rows.push(info.more + " more not shown.");
  if (info.before === "unknown") rows.push("AMC cannot compare with the addresses from before.");
  if (info.leftOut.length) rows.push("AMC could not look inside " + info.leftOut.join(", ") + ".");
  return rows;
}

export const NOTHING_FOUND = "AMC found nothing to flag in the text it checked.";
export function findings(paper) {
  const rows = [];
  if (paper.found) rows.push(paper.found);
  for (const file of paper.files.slice(1)) {
    if (file.found || file.kind !== "text") rows.push(file.path + " · " + (file.found || "AMC could not look inside."));
  }
  if (!rows.length && paper.text != null) rows.push(NOTHING_FOUND);
  return rows;
}

export function restrictions(limits) {
  const rows = [];
  if (limits.closedTools.length) rows.push("Closed for the rest of this chat, including helpers · " + limits.closedTools.join(", "));
  if (limits.onlyAfterFiles.length) rows.push("Only after opening files that match " + limits.onlyAfterFiles.join(", "));
  if (limits.onlyWhenYouAsk) rows.push("Only you can start it.");
  if (limits.notInTheMenu) rows.push("It stays out of the menu.");
  return rows;
}
