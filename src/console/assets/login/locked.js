// AMC is locked (docs/RBAC.md): the same person types the password and goes on where they were. api.js leads here when an
// answer says that this browser is locked.
import { apiPost } from "../api.js";
import { html } from "../look/html.js";
import { noPassphrase } from "./facts.js";
import { lock } from "./view.js";

/** @returns {import("../look/html.js").Html} */
export const lockedView = (name) => lock("AMC is locked.", html`<p>Signed in as <bdi>${name}</bdi>. Your AIs go on working.</p>
  <form method="post" data-act="unlock">
    <input type="text" name="username" value="${name}" autocomplete="username" readonly hidden>
    <div class="field-in w-pass"><label for="loginPass">Your password</label>
      <input id="loginPass" name="password" type="password" required maxlength="1024" autocomplete="current-password">
      <button type="button" class="link" data-act="peek" aria-controls="loginPass">Show it</button></div>
    <p id="ownerError" role="alert" hidden></p>
    <button type="submit" class="btn go full">Open AMC again</button></form>
  <button type="button" class="btn quiet" data-act="cancel">Sign in as somebody else</button>`, name, 24);

/** The answer says in its own words what is wrong. */
export const lockedProblem = (error) => ["PASSWORD_WRONG", "TOO_MANY_TRIES"].includes(error?.code) ? error.message
  : error?.code === "VAULT_LOCKED" ? noPassphrase : error?.status === 429 ? "Too many attempts. Wait a minute before trying again."
    : "AMC could not finish that step. Try again in a moment.";

export async function unlock(form) {
  const password = form.elements.password.value;
  form.elements.password.value = "";
  try {
    await apiPost("/auth/unlock", { password });
    return true;
  } catch (error) {
    if (error.status === 401) return false; // the sign-in has ended meanwhile
    throw error;
  }
}
