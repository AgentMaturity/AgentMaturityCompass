// AMC is locked (docs/RBAC.md): the same person types the password and goes on where they were. api.js leads here when an
// answer says that this browser is locked. The same page stands before a sign-in whose password somebody else made: the
// person chooses an own one and then goes on.
import { apiPost } from "../api.js";
import { html } from "../look/html.js";
import { noPassphrase, remaining } from "./facts.js";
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

/** `given`: the password that the person typed a moment ago. After a reload the page asks for it again. */
export const ownPasswordView = (name, madeBy, given) => lock("Choose a password of your own", html`<p>You signed in as <bdi>${name}</bdi>. <bdi>${madeBy}</bdi> knows this password, so it does not count as yours.</p>
  <form method="post" data-act="own">
    <input type="text" name="username" value="${name}" autocomplete="username" readonly hidden>
    ${!given && html`<div class="field-in"><label for="givenPass">The password you were given</label>
      <input id="givenPass" name="given" type="password" required maxlength="1024" autocomplete="current-password"></div>`}
    <div class="field-in w-pass"><label for="loginPass">Your own password</label>
      <input id="loginPass" name="password" type="password" required minlength="12" maxlength="1024" autocomplete="new-password" aria-describedby="w-len">
      <button type="button" class="link" data-act="peek" aria-controls="loginPass">Show it</button>
      <small id="w-len" aria-live="polite">${remaining(0)}</small></div>
    <p id="ownerError" role="alert" hidden></p>
    <button type="submit" class="btn go full">Save my password</button></form>
  <button type="button" class="btn quiet" data-act="cancel">Sign in as somebody else</button>`, name, 24);

/** The answer says in its own words what is wrong. */
export const lockedProblem = (error) => ["PASSWORD_WRONG", "TOO_MANY_TRIES", "PASSWORD_SAME", "PASSWORD_WEAK"].includes(error?.code) ? error.message
  : error?.code === "VAULT_LOCKED" ? noPassphrase : error?.status === 429 ? "Too many attempts. Wait a minute before trying again."
    : "AMC could not finish that step. Try again in a moment.";

/** True: the person is in with the new password. False: the sign-in page asks for it, or for whatever comes first. */
export async function chooseOwn({ elements: { password, given: typed } }, given) {
  const body = { password: typed ? typed.value : given, newPassword: password.value };
  for (const field of [password, typed]) if (field) field.value = "";
  try {
    return (await apiPost("/auth/own-password", body)).signedIn === true;
  } catch (error) {
    if (error.status === 401 || error.code === "NOTHING_TO_CHOOSE") return false;
    throw error;
  }
}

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
