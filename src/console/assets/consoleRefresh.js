// Keeping console views current without a manual reload, through the triggers the console already has: the org event
// stream and a page restored from the back-forward cache. No polling loop of its own.

// The page each window last drew, and for whom; one pageshow listener per window reads it.
const restoreWatch = new WeakMap();

// The views that show task, session and approval state. Other pages may hold input not sent yet (an industry pack's
// answers, a form), which a reload would throw away; the task page pauses itself on a restore instead.
const RESTORED_VIEWS = new Set(["home", "runtime", "evidence", "approvals"]);

/** Whether a page restored from the back-forward cache should read its data again. */
export function reloadsWhenRestored(page) {
  return RESTORED_VIEWS.has(page);
}

/**
 * A page shown again from the back-forward cache is hidden until Studio says who is signed in. With no session, a failed
 * check or a different person it reloads; for the same person it reloads only the views above and shows other pages as
 * they were, so unsent input survives.
 */
export function reloadWhenRestored(watch, win = window) {
  const registered = restoreWatch.has(win);
  restoreWatch.set(win, watch);
  if (registered) return;
  win.addEventListener("pageshow", (event) => { if (event.persisted) return checkRestored(win); });
}

async function checkRestored(win) {
  const body = win.document.body;
  // display, not visibility: no descendant can show itself again while the session is checked.
  body.style.display = "none";
  const { page, userId, signedIn, currentUser } = restoreWatch.get(win);
  let samePerson = false;
  try {
    samePerson = Boolean(await signedIn()) && (currentUser()?.userId ?? null) === userId;
  } catch {
    samePerson = false;
  }
  if (!samePerson || reloadsWhenRestored(page)) {
    win.location.reload();
    return;
  }
  body.style.display = "";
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
