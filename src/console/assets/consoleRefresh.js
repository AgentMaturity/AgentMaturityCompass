// Keeping console views current without a manual reload, through the triggers the console already has: the org event
// stream and a page restored from the back-forward cache. No polling loop of its own.

// The page each window last drew, and for whom; one pageshow listener per window reads it.
const restoreWatch = new WeakMap();

// The views that show task, session and approval state. Other pages may hold input not sent yet (an industry pack's
// answers, a form), which a reload would throw away; the task page pauses itself on a restore instead.
const RESTORED_VIEWS = new Set(["home", "runtime", "evidence", "approvals", "agent", "fleet"]);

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
  const previous = restoreWatch.get(win);
  const identity = permissions(watch.currentUser());
  restoreWatch.set(win, { ...watch, identity, generation: previous?.generation ?? 0 });
  if (previous) return;
  win.addEventListener("pagehide", (event) => {
    if (!event.persisted) return;
    restoreWatch.get(win).generation++;
    win.document.body.style.display = "none";
  });
  win.addEventListener("pageshow", (event) => { if (event.persisted) return checkRestored(win); });
}

function permissions(user) {
  return JSON.stringify([user?.workspaceId, [...(user?.roles ?? [])].sort()]);
}

async function checkRestored(win) {
  const body = win.document.body;
  body.style.display = "none";
  const watch = restoreWatch.get(win);
  const generation = ++watch.generation;
  const { page, userId, signedIn, currentUser, identity } = watch;
  let samePerson = false;
  try {
    const active = await signedIn();
    const user = currentUser();
    samePerson = Boolean(active && userId && user?.userId === userId && permissions(user) === identity);
  } catch {
    samePerson = false;
  }
  if (generation !== restoreWatch.get(win).generation) return;
  if (!samePerson || reloadsWhenRestored(page)) {
    win.location.reload();
    return;
  }
  body.style.display = "";
  watch.onResume?.();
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
