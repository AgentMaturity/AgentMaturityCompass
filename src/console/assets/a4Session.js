import { apiGet, navigationPending, navigationVersion, waitForPage } from "./api.js";
import { me, notice, pauseWrites, resumeWrites, retireEditor, root as app, setClaimSink, setShowClaims, showClaims } from "./a4Send.js";

export function sameSession(active) {
  return Boolean(me?.userId && active?.userId === me.userId &&
    active.workspaceId === me.workspaceId && me.nativeCsrfToken && active.nativeCsrfToken === me.nativeCsrfToken &&
    Array.isArray(active.roles) && Array.isArray(me.roles) &&
    JSON.stringify([...active.roles].sort()) === JSON.stringify([...me.roles].sort()));
}

/** Pin drafts to the session that opened the page, including after a canceled navigation. */
export function watchA4Session(root = app) {
  let epoch = 0;
  const session = { current, onPause: null, onResume: null, onDiscard: null };

  function discard() {
    retireEditor();
    // Destroy the editor and its event handlers. An earlier read that finishes
    // after this point can only render into the detached original.
    const message = root.cloneNode(false);
    message.removeAttribute("aria-busy");
    message.hidden = false;
    message.innerHTML = '<section class="card" role="alert"><h2>Check your account</h2><p>AMC could not confirm the same sign-in. Unsaved choices on this page were cleared.</p><a href="">Sign in again or reload this project</a></section>';
    root.replaceWith(message);
    root.replaceChildren();
    notice?.remove();
    showClaims([]);
    setClaimSink(null);
    setShowClaims(() => {});
    document.getElementById("claimStrip")?.remove();
    delete document.body.dataset.a4Checking;
    session.onDiscard?.();
  }

  async function current() {
    while (root.isConnected) {
      if (navigationPending() && !await waitForPage()) return false;
      if (!root.isConnected) return false;
      const version = navigationVersion(), started = epoch;
      const active = await apiGet("/auth/me").catch(() => null);
      if (!root.isConnected) return false;
      // A status response obtained before hiding or unloading cannot vouch for
      // the account that resumed. A newer check owns the decision.
      if (started !== epoch || version !== navigationVersion() || navigationPending()) continue;
      if (sameSession(active)) return true;
      discard();
    }
    return false;
  }

  function pause() {
    if (!root.isConnected) return;
    ++epoch;
    pauseWrites();
    root.hidden = true;
    document.body.dataset.a4Checking = "";
    session.onPause?.();
  }

  async function resume() {
    pause();
    const started = epoch;
    if (document.hidden || !await current() || started !== epoch || document.hidden || !root.isConnected) return;
    delete document.body.dataset.a4Checking;
    root.hidden = false;
    resumeWrites();
    session.onResume?.();
  }

  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); else void resume(); });
  window.addEventListener("beforeunload", () => void resume());
  window.addEventListener("pagehide", pause);
  window.addEventListener("pageshow", event => { if (event.persisted) void resume(); });
  window.addEventListener("focus", () => { if (!document.hidden) void resume(); });
  return session;
}
