// Keeping console views current without a manual reload, through the triggers the console already has: the org event
// stream and a page restored from the back-forward cache. No polling loop of its own.

let restoreWatched = false;

// The views that show task, session and approval state. Other pages may hold input not sent yet (an industry pack's
// answers, a form), which a reload would throw away; the task page pauses itself on a restore instead.
const RESTORED_VIEWS = new Set(["home", "runtime", "evidence", "approvals"]);

/** Whether a page restored from the back-forward cache should read its data again. */
export function reloadsWhenRestored(page) {
  return RESTORED_VIEWS.has(page);
}

/** A page shown again from the back-forward cache reloads, so its figures are read again (as tracePromptPlayground.js does). */
export function reloadWhenRestored(win = window) {
  if (restoreWatched) return;
  restoreWatched = true;
  win.addEventListener("pageshow", (event) => { if (event.persisted) win.location.reload(); });
}

/**
 * An org event handler for the Home "Waiting for you" tile: an approval event drops the count kept in this tab and
 * draws the tile from a fresh count. Other events change nothing.
 */
export function approvalTileRefresher({ forget, count, draw }) {
  return async (event) => {
    if (!String(event?.type || "").startsWith("APPROVAL_")) return;
    forget();
    draw(await count());
  };
}
