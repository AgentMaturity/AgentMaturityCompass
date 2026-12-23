import { apiGet, apiNativeRequest } from "../api.js";
import { readApi } from "../hpKit.js";
import { clock } from "./facts.js";

export const policy = () => readApi("/api/v1/policy/controls").catch(() => null);
export const workspace = () => apiNativeRequest("/api/v1/a4/options").then(
  v => typeof v?.workspace?.readOnly === "boolean" ? v.workspace : { denied: true },
  error => error.code === "A4_PREVIEW_DISABLED" ? { unavailable: true } : { denied: true });

function sameSession(me, original) {
  return !!me?.userId && me.userId === original?.userId && me.issuedTs === original.issuedTs &&
    Array.isArray(me.roles) && String(me.roles) === String(original.roles);
}

export async function stillHere(api) {
  const me = await apiGet("/auth/me");
  if (api.state.signedOut) return false;
  if (sameSession(me, api.me)) return true;
  api.shut();
  api.draw({ signedOut: true, readOnly: true });
  api.toast("The account changed. Open this page again.", { stay: true });
  return false;
}

export function issue(error) {
  const { status, code, message } = error;
  if (code === "CATALOG_RECOVERY_ONLY") return "AMC was updated. First somebody must check what changed on the Build an agent page.";
  if (code === "ACCOUNT_NEEDED") return "This needs an account so AMC knows who decided.";
  if (code === "KEY_REVOKED") return "The key that signs this was taken back. Check the settings before trying again.";
  if (code === "REQUEST_CONFLICT" || code === "LIMITS_CHANGED") return "It changed while you were reading. Open it again.";
  if (/LOCK_BUSY/.test(message)) return "Another window is saving. Try again in a moment.";
  if (status === 423 || /vault locked/i.test(message)) return "AMC’s signing keys are locked. Unlock them on the computer where AMC runs.";
  if (status === 429) return "Too many requests. Wait a minute and try again.";
  if (status === 403 && /signature|read.only/i.test(message)) return locked;
  if (status === 403 && code?.startsWith("NATIVE_")) return "Open this page again from the address you signed in with.";
  if (status === 403) return "Your sign-in or role changed. Open this page again.";
  if (status === 401) return "Sign in again to continue.";
  return "AMC could not finish this. Look at the page again before you repeat it.";
}

export const locked = "AMC cannot check its own settings, so it changes nothing. Run amc doctor on the computer where AMC runs.";

// Keep names and permissions tied to the person who opened the page.
export function onReturn(api, refresh) {
  if (api.state.signedOut) return;
  let hidden;
  const check = async () => {
    if (document.hidden) { hidden = Date.now(); return; }
    if (!hidden || Date.now() - hidden < 300000 || document.querySelector("dialog[open], .y-drawer")) return;
    hidden = 0;
    let me;
    try {
      me = await apiGet("/auth/me");
    } catch (error) {
      if (error.status === 401) return api.draw({ signedOut: true });
      api.toast(stale(api.state.at), { stay: true });
      return api.draw({ readOnly: true, problem: "Open the page again before making changes." });
    }
    if (!sameSession(me, api.me)) {
      api.draw({ signedOut: true });
      if (me) api.toast("The account changed. Open this page again.", { stay: true });
      return;
    }
    await refresh(me);
  };
  document.addEventListener("visibilitychange", check);
  return () => document.removeEventListener("visibilitychange", check);
}

export const stale = at => `AMC could not read the latest changes. Showing information as of ${clock(at)}.`;
