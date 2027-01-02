// "Change it" beside Your password: the old one, the new one, and the six numbers of a linked phone. What went wrong
// stands in the form. When it worked, the page opens again, because this window has a new sign-in then.
import { apiNativeRequest } from "../api.js";
import { commandName } from "../login/facts.js";
import { fill, html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { plainErrorText } from "../plainError.js";
import { localStudio, owner } from "../self/facts.js";
import { close, command } from "../self/parts.js";

const CHANGED = "amc-password-changed";
const open = (api, content) => api.show(content, { label: "Change your password", look: "ask" });

/** Read once by the page that opens after the change. */
export function passwordNote() {
  const changed = sessionStorage.getItem(CHANGED);
  sessionStorage.removeItem(CHANGED);
  return changed ? "Your new password counts from now on. All your other sign-ins have ended." : undefined;
}

const form = (me) => html`<form class="y-invite" data-act="password-save"><h2>Change your password</h2>
  <p>All your other sign-ins end. This window stays open.</p>
  <label>The password you have now<input id="oldPassword" name="password" type="password" autocomplete="current-password" maxlength="1024" required autofocus></label>
  <label>Your new password (at least 12 characters)<input id="nextPassword" name="newPassword" type="password" autocomplete="new-password" minlength="12" maxlength="1024" required></label>
  <label>The new password once more<input id="nextAgain" name="again" type="password" autocomplete="new-password" maxlength="1024" required></label>
  ${(owner(me) || me.secondStep) && html`<label>The six numbers from your phone<input id="ownCode" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="12"></label>`}
  <p id="passwordResult" class="y-wrong" role="alert"></p>
  <div class="actions"><button type="submit" class="btn go">Change my password</button>${close("Not now")}</div>
  <h3>You do not know it any more?</h3>
  ${owner(me) || me.secondStep ? command(`amc user password ${commandName(me.username)} --spare-code`, "In a terminal on the computer where AMC runs. It asks for one of your recovery codes.")
    : html`<p>An owner can set a new one for you on the page People.</p>`}</form>`;

/** Never offer a form whose words somebody in the same network could read on the way. */
const readable = () => location.protocol !== "https:" && !localStudio(location);

export const passwordActs = {
  "step-open"(_, __, api) {
    if (readable()) return api.ask("Add a second step",
      "Link your phone at the computer where AMC runs, or through an encrypted address. Here somebody in your network could read your password.", close());
    return api.show(html`<form class="y-invite" data-act="step-start"><h2>Add a second step</h2>
      <p>You need an app on your phone that shows six numbers, for example Google Authenticator, 1Password or the passwords app of your phone. On the next page you scan a picture with it.</p>
      <p>From then on AMC asks for the six numbers when you sign in. Your other sign-ins end.</p>
      <label>Your password<input id="stepPassword" name="password" type="password" autocomplete="current-password" maxlength="1024" required autofocus></label>
      <p id="passwordResult" class="y-wrong" role="alert"></p>
      <p>Every AMC that opens this folder must have this version. An older one drops your second step when it saves the list of accounts.</p>
      <div class="actions"><button type="submit" class="btn go">Link my phone</button>${close("Not now")}</div></form>`, { label: "Add a second step", look: "ask" });
  },
  async "step-start"(_, element, api) {
    const field = element.querySelector("#stepPassword"), place = element.querySelector("#passwordResult");
    fill(place, html``);
    try {
      await apiNativeRequest("/api/v1/account/second-step", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { password: field.value } });
      location.assign("./login?phone&next=profile");
    } catch (error) {
      fill(place, html`${plainErrorText(error)}`);
      field.value = "";
      field.focus();
    }
  },
  "password-open"(_, __, api) {
    if (readable()) return api.ask("Change your password",
      "Change your password at the computer where AMC runs, or through an encrypted address. Here somebody in your network could read it.", close());
    return open(api, form(api.me));
  },
  async "password-save"(_, element, api) {
    const say = (words) => { const place = element.querySelector("#passwordResult"); if (place) fill(place, html`${words}`); };
    const { password, newPassword, again, code } = Object.fromEntries(new FormData(element));
    if (newPassword !== again) { say("The two new passwords are not the same."); return element.querySelector("#nextAgain").focus(); }
    say("");
    try {
      const { signedIn } = await apiNativeRequest("/api/v1/account/password", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken,
        body: { password, newPassword, ...(code ? { oneTimeCode: code } : {}) } });
      if (signedIn) { sessionStorage.setItem(CHANGED, "1"); return location.reload(); }
      return open(api, html`<h2>Your new password is saved</h2><p>All your sign-ins have ended. Sign in with the new password.</p>
        <div class="actions">${btn("Sign in", { go: true, to: "./login" })}</div>`);
    } catch (error) {
      say(plainErrorText(error));
      const field = element.querySelector({ PASSWORD_WRONG: "#oldPassword", CODE_WRONG: "#ownCode" }[error.code] ?? "#nextPassword");
      if (field) { if (field.id !== "nextPassword") field.value = ""; field.focus(); }
    }
  }
};
