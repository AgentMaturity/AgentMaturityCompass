// Small HTML helpers the A4 console renderers share, moved unchanged from a4View.js (the a4-plain split).

/** Navigation only. Both Home and Find go through the same review path for a given pack. */
export function packStartHref(packId, demo, owner) {
  const id = encodeURIComponent(packId);
  if (demo) return "./a4?pack=" + id;
  return owner ? "./a4?try=1&pack=" + id + "&brief=1" : "./a4?new=1&pack=" + id;
}

export function esc(value) {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export const desktopPreview = () => !!globalThis.navigator?.userAgent?.includes("AMCStudio/1");
// The Windows preview keeps external reading separate from its workspace.
// This hint controls presentation only. The native host decides what may open.
export const windowsPreview = () => !!globalThis.navigator?.userAgent?.includes("AMCWindows/1");

export function desktopCheckLink() {
  return desktopPreview() ? '<a href="./assets/desktop-check.html">Check a saved file</a>' : "";
}

export function checkerGuide(other) {
  return desktopPreview() ? `Save the code before leaving this page. ${desktopCheckLink()} in AMC and paste the code.` : other;
}

export function referenceLink(title, url, print = false) {
  if (!print && windowsPreview()) {
    return `<label>${esc(title)} · Copy this address to read it outside AMC
      <input readonly spellcheck="false" value="${esc(url)}"></label>`;
  }
  return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${esc(title)}</a>`;
}

export const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const stageTitle = (stage) => (typeof stage === "string" && stage ? stage[0].toUpperCase() + stage.slice(1) : "");
export const time = (ts) => (Number.isSafeInteger(ts) ? `${new Date(ts).toISOString().slice(0, 19).replace("T", " ")} UTC` : "");
export const codes = (list) => (Array.isArray(list) ? list.map((code) => `<code>${esc(code)}</code>`).join(" ") : "");
export const shown = (value) => (typeof value === "string" ? value : JSON.stringify(value));
export const list = (rows, empty) => (rows.length ? `<ul class="a4-rows">${rows.join("")}</ul>` : `<p class="muted">${empty}</p>`);

export const cardLabel = (card) => {
  const [stage, id] = String(card ?? "").split(":");
  return id ? `${stageTitle(stage)} › ${id}` : String(card ?? "");
};
