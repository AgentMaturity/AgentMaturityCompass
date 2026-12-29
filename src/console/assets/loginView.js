import { html } from "./look/html.js";
// The console sign-in card (LIVE-UX-01). Pure: options in, HTML out; app.js attaches the handlers. The card says how an
// account is created for the deployment it is served from, and never invites a non-first user to run `amc user init`,
// which refuses existing logins unless the operator explicitly forces a replacement.

const DEMO_BANNER = '<p class="banner">Local demo mode creates a no-login session on loopback only. If this screen remains after startup, refresh the page once.</p>';
// The "no account yet" steps, collapsed under the form so a beginner sees what AMC is and the sign-in fields first.
const LOCAL_HINT = html`<ol>
          <li>Ask an OWNER of this workspace to run <code>amc user add --username &lt;you&gt; --role &lt;role&gt;</code> in its folder.</li>
          <li>They tell you your username and password.</li>
          <li>Sign in above.</li>
        </ol>
        <p class="muted">Brand-new workspace with no accounts at all? In the terminal where you ran <code>amc up</code>, create the first account once with
        <code>amc user init --username &lt;you&gt;</code>. Only <code>--force</code> replaces any existing logins. Never use it to add a person.</p>`;
// A host login alone is answered 403 "membership required" on /w/<id>/: the membership grant is the second step.
const HOST_HINT = html`<ol>
          <li>Ask the host administrator to create your host login with
          <code>amc host user add --dir &lt;hostDir&gt; --username &lt;you&gt; --password-file &lt;file&gt;</code>.</li>
          <li>Ask them to grant it this workspace with
          <code>amc host membership grant --dir &lt;hostDir&gt; --username &lt;you&gt; --workspace &lt;id&gt; --role &lt;role&gt;</code>
          (the id follows /w/ in this page's address).</li>
          <li>Sign in above.</li>
        </ol>`;
// What a person can do who forgot the password. Nothing on this page takes a spare code for one: that way is a terminal
// on the computer that keeps the workspace.
const SPARE = html`<code>amc user password &lt;you&gt; --spare-code</code>`;
/** @param {import("./look/html.js").Html} [line] the command of the second way, with a button where the page can copy it */
const forgotHelp = (line = SPARE) => html`<p><strong>Ask an owner of this workspace.</strong> They open People and roles, press New password beside your name and tell
          you the new one. If you are an owner whose
          phone and codes are gone too, they make a new account for you under another name and switch the old one off.</p>
        <p><strong>You are an owner and have a spare code.</strong> That is one of the eight recovery codes you saved when you linked your phone.
          Go to the computer that keeps this workspace:</p>
        <ol>
          <li>Open the app Terminal. On a Mac press Cmd and Space, type Terminal and press Enter.</li>
          <li>Type <code>cd</code> and a space. Drag the folder where AMC works into that window and press Enter.</li>
          <li>Copy this line, paste it there and press Enter: ${line}</li>
          <li>AMC needs the vault passphrase. It uses the saved one after your yes, or asks for it. A passphrase that AMC made
            itself stands in that folder, in the file <code>.amc/local-vault-passphrase</code>.</li>
          <li>Type one of your codes, then a new password. After that, sign in.</li>
        </ol>
        <p><strong>Neither.</strong> While the vault still opens on that computer, make a new owner there: run
          <code>amc user add --username &lt;new name&gt; --role OWNER</code>, then <code>amc user protect &lt;new name&gt;</code>, and sign in with
          that name. If the vault does not open and no other owner can sign in, there is no way back into this workspace. Start a new one in a
          new folder and keep the old one: its records can still be checked, but AMC cannot add to them or open what it stored encrypted.</p>
        <p class="muted">You use the Mac app? It made your password and keeps it in Keychain Access, under <code>amc-console</code>. If the terminal
          does not know <code>amc</code>, write <code>cd ~/"Library/Application Support/Agent Maturity Compass/workspace" &amp;&amp;
          ../runtime/node_modules/.bin/amc</code> in its place. After a new password, change the one in Keychain Access too.</p>`;
const HOST_FORGOT = html`<p>AMC cannot change the password of a shared-host login. Ask the host administrator for a new login. The steps stand on the page where you sign in, under “No account yet?”.</p>`;
const NO_ACCOUNT = "No console account exists yet in this workspace. In the terminal where you ran amc up, run "
  + "amc user init --username <you> (asks for a password), then sign in here.";

/** The ways back for somebody who forgot the password. @param {boolean} [hostMode] @param {import("./look/html.js").Html} [line] see forgotHelp */
export const loginForgot = (hostMode, line) => hostMode ? HOST_FORGOT : forgotHelp(line);

/** The same advice in the standalone and embedded forms.
 * @param {boolean} [hostMode] @param {import("./look/html.js").Html} [line] see forgotHelp @returns {import("./look/html.js").Html} */
export function loginHelp(hostMode, line) {
  return html`<details class="auth-help">
        <summary>No account yet? How to get one</summary>
        ${hostMode ? HOST_HINT : LOCAL_HINT}
      </details>
      <details class="auth-help" id="loginForgot">
        <summary>Forgot your password?</summary>
        ${loginForgot(hostMode, line)}
      </details>`;
}

/** The card's markup. demoMode keeps the demo banner and names no command; hostMode is a /w/<id>/ console. */
export function loginCardHtml({ demoMode = false, hostMode = false, setup = "closed" } = {}) {
  if (!demoMode && !hostMode && setup === "creating") {
    return '<div class="card auth-card" role="status"><h2>Creating your account</h2>' +
      '<p>Finish setup in the window where you entered your code. Then reload this page to sign in.</p></div>';
  }
  if (!demoMode && !hostMode && setup === "desktop-restart") {
    return '<div class="card auth-card" role="status"><h2>Your setup code expired</h2>' +
      '<p>Close and reopen AMC to get a new code. Your workspace will be here when you return.</p></div>';
  }
  const first = !demoMode && !hostMode && setup === "terminal-code";
  const command = !demoMode && !hostMode && setup === "command";
  return `
    <div class="card auth-card">
      <img class="auth-logo" src="./assets/icons/compass.svg" alt="" width="56" height="56" />
      <h2>${first || command ? "Create the first owner account" : "Sign in to AMC"}</h2>
      ${first ? '<p>Enter the private setup code from the AMC window or the terminal where you ran <code>amc up</code>. It expires in 10 minutes. Choose a password with at least 12 characters. Have an authenticator app ready for the next step.</p>' :
        command ? '<p>Keep Studio running. In another terminal in this workspace, type <code>amc account</code> and follow its link. For manual setup, run <code>amc user init --username owner</code>, choose your password and run <code>amc user protect owner</code>. Sign in below and use the setup code when asked.</p>' :
        '<p class="auth-lead">Build, run and check AI agents for regulated work.</p>'}
      ${demoMode ? DEMO_BANNER : ""}
      <form id="loginForm" method="post">
        ${first ? '<label for="firstOwnerCode">Setup code</label><input id="firstOwnerCode" type="password" autocomplete="off" required />' : ""}
        <label for="loginUser">Username</label>
        <input id="loginUser" name="username" autocomplete="username" required />
        <label for="loginPass">Password</label>
        <input id="loginPass" name="password" type="password" autocomplete="${first ? "new-password" : "current-password"}" required />
        <details class="auth-advanced"${first ? " hidden" : ""}>
          <summary>Advanced: pairing code</summary>
          <label for="pairCode">Pairing code (LAN mode only)</label>
          <input id="pairCode" name="pairingCode" autocomplete="off" />
          <p class="muted">Only needed when this console runs in LAN mode and an OWNER gave you a code.</p>
        </details>
        <button id="loginBtn" type="submit">${first ? "Create owner and sign in" : "Sign in"}</button>
      </form>
      ${demoMode || command ? "" : first ? '<p>Code expired or already used? Refresh this page for the next step.</p>' : loginHelp(hostMode)}
      <div class="auth-more">
      <details>
        <summary>Emergency: use admin token</summary>
        <p class="muted">For emergencies only: the admin token lets someone with terminal access in when username and password sign-in is not possible.</p>
        <div class="row wrap">
          <input id="adminTokenInput" type="password" placeholder="x-amc-admin-token" aria-label="Admin token" />
          <button id="adminTokenBtn" type="button" class="secondary">Use admin token</button>
        </div>
      </details>
      <details>
        <summary>Pair another device (LAN mode)</summary>
        <p class="muted">The QR code is this console's login address for a phone on the same network; pairing needs LAN mode (<code>amc studio lan enable</code>) and an OWNER account.</p>
        <div class="row wrap">
          <button id="pairCodeCreateBtn" type="button" class="secondary">Create pairing code</button>
          <span class="muted">OWNER role required</span>
        </div>
        <pre id="authOut" class="muted" aria-live="polite"></pre>
        <div id="pairQr" class="card"></div>
      </details>
      </div>
    </div>
  `;
}

// Studio answers "invalid credentials" for every refusal (wrong password, revoked account, unreadable users file),
// so this one message names both causes and never says which accounts exist.
const WRONG_PASSWORD = "Sign-in failed: the user name or password is wrong, or this account cannot sign in (ask the workspace owner). "
  + "Check both and try again.";

/** The status line after a failed sign-in: Studio's "no users.yaml" and wrong-password replies become plain next steps; any other error is shown as is.
 * `help` says that the card on the page has the "Forgot your password?" part. */
export function loginFailureText(message, help = true) {
  if (String(message).includes("users config missing")) return NO_ACCOUNT;
  if (String(message) === "invalid credentials") return WRONG_PASSWORD + (help ? ' If you forgot the password, open "Forgot your password?" on this page.' : "");
  return `Sign-in failed: ${message}`;
}

/** The page to open after sign-in (M9): a console page name with an optional query, so `./<next>` cannot leave the console. */
export function safeNextPage(raw) {
  const value = typeof raw === "string" ? raw : "";
  return /^[A-Za-z][\w-]*(?:\?[\w%=&.,:+-]*)?$/.test(value) && !/^login(?:\?|$)/.test(value) ? value : null;
}
