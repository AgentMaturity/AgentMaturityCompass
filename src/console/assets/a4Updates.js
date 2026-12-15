import { esc } from "./a4Html.js";

const messages = {
  unobserved: "No saved checks. The first reading gives you a starting point.",
  baseline: "First reading saved. Check again later to compare updates.",
  mixed: "Some sources have a comparison. Others have only a first reading.",
  partial: "The check is incomplete. Some sources have no reading or could not be reached.",
  unavailable: "The last check couldn’t read any live source. Earlier matches are still listed.",
  compared: "Each live source has been compared with a previous reading."
};
const labels = { "manual-only": "Check by hand", unobserved: "No reading", baseline: "First reading",
  error: "Couldn’t read", unchanged: "Unchanged", changed: "Feed changed" };

function time(value) {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function link(title, address, feed) {
  try {
    const url = new URL(address);
    if (url.protocol === "https:" && !url.username && !url.password && url.origin === new URL(feed.url).origin) {
      return `<a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${esc(title)}</a>`;
    }
  } catch { /* a malformed publisher address is shown as text */ }
  return esc(title);
}

function reading(source) {
  const last = source.lastSuccessfulAt ? " · Last read " + time(source.lastSuccessfulAt) : "";
  return `<li>${link(source.name, source.url, source)}
    <span>${esc((labels[source.status] ?? "Needs review") + last)}</span></li>`;
}

function notice(item, observations) {
  const publisher = observations.find(source => source.feedId === item.feedId);
  const published = item.publishedDate == null ? "" : " · Published " + new Date(item.publishedDate).toISOString().slice(0, 10);
  return `<li>${link(item.title, item.source, publisher)}
    <span>${esc(publisher?.name ?? "Review publication")}${esc(published)}</span></li>`;
}

function saved(report) {
  const { observations, changes, count, manualCount, historyHash } = report;
  const next = Math.min(...observations.filter(o => o.nextCheckAt).map(o => o.nextCheckAt));
  const status = report.checkedAt ? "Last check " + time(report.checkedAt) + ". " : "";
  const later = !report.dueCount && Number.isFinite(next) ? "Next check from " + time(next) + "." : "";
  return `${status || later ? `<p>${esc(status + later)}</p>` : ""}
    ${count ? `<details><summary>Review ${esc(count)} saved ${count === 1 ? "match" : "matches"}</summary>
      <p>These headlines matched keywords. Open the publication and confirm what applies with a reviewer.</p>
      ${report.truncated ? "<p>Only the 60 most recent matches are shown.</p>" : ""}
      <ul>${changes.map(item => notice(item, observations)).join("")}</ul></details>` : ""}
    <p>${esc(manualCount)} sources need manual review. This check cannot tell you whether your agent follows the law.</p>
    <details><summary>See each source</summary><ul>${observations.map(reading).join("")}</ul>
      ${historyHash ? `<p>AMC verified the workspace signature on the saved reading. Each publisher’s claims still need review.</p>
      <p>Record fingerprint</p><code>${esc(historyHash)}</code>` : ""}
    </details>`;
}

export function mountUpdates(panel, read, check) {
  if (!panel || !read || !check) return;
  const output = panel.querySelector("[data-readings]");
  const status = panel.querySelector("[role=status]");
  const button = panel.querySelector("button");
  let loaded = false, due = 0;
  async function refresh(contact) {
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = contact ? "Reading public updates…" : "Reading saved checks…";
    try {
      const report = await (contact ? check() : read());
      output.innerHTML = saved(report);
      due = report.dueCount;
      status.textContent = messages[report.state] ?? "Review the source list.";
    } catch (error) {
      output.replaceChildren();
      status.textContent = error.status === 403 ? "Check your access with the workspace owner."
        : error.status === 409 ? "AMC couldn’t confirm the signed reading. Reload the saved checks or ask the owner to check signing access."
        : "AMC couldn’t load the source check. Read the saved result before trying again.";
      due = 0;
    } finally {
      button.textContent = due ? `Check ${due} public ${due === 1 ? "source" : "sources"}` : "Reload saved checks";
      button.hidden = button.disabled = false;
    }
  }
  panel.ontoggle = () => {
    if (panel.open && !loaded) { loaded = true; void refresh(false); }
  };
  button.onclick = () => void refresh(due > 0);
}
