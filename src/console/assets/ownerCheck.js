function screen(root, step, title, lead) {
  root.innerHTML = `<section class="card auth-card owner-check" aria-labelledby="ownerTitle">
    <header><img src="./assets/icons/compass.svg" alt="" width="32" height="32">
      <span>AMC <span aria-hidden="true">/</span> ${step}</span></header>
    <h2 id="ownerTitle" tabindex="-1">${title}</h2><p class="auth-lead">${lead}</p>
    <div id="ownerFields"></div></section>`;
  root.querySelector("#ownerTitle").focus({ preventScroll: true });
  window.scrollTo(0, 0);
  return root.querySelector("#ownerFields");
}

const sharedHost = () => /^\/(?:w|host)\//.test(window.location.pathname);
/** What one saved code opens. A shared host has no terminal way to a new password, so there a code only links a new phone. */
export const codesAdvice = shared => shared ? "Each code works once. Keep the list separate from your password."
  : "Each code works once. It links a new phone, or it sets a new password in a terminal on the computer that keeps this workspace. "
    + "Somebody with this list and that computer can take over your account. Keep the list separate from your password.";

function backup(root, values, done) {
  const fields = screen(root, "Account setup · 2 of 2", "Save your recovery codes",
    "Lost your phone? Use one code to link a new authenticator. Save these in a private password manager or write them down.");
  fields.innerHTML = `<div id="ownerBackup"></div><p class="muted">${codesAdvice(sharedHost())} You’ll only see it here.</p>
    <label class="kept"><input type="checkbox" id="ownerKept"> I saved my codes somewhere safe</label>
    <button id="ownerConfirm" type="button" disabled>Open my workspace</button>`;
  for (const value of values) {
    const code = document.createElement("code");
    code.append(value.slice(0, 18), document.createElement("wbr"), value.slice(18));
    fields.querySelector("#ownerBackup").append(code);
  }
  const kept = fields.querySelector("#ownerKept");
  const confirm = fields.querySelector("#ownerConfirm");
  kept.addEventListener("change", () => { confirm.disabled = !kept.checked; });
  confirm.addEventListener("click", async () => {
    if (!kept.checked) return;
    confirm.disabled = true;
    fields.querySelector("#ownerBackup").replaceChildren();
    await done();
  });
}

/** @returns {void} Draw the matrix supplied by Studio with its four-module quiet zone. */
export function drawOwnerQr(canvas, qr) {
  const size = canvas.width = canvas.height = (qr.length + 8) * 6;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "black";
  qr.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === "1") ctx.fillRect((x + 4) * 6, (y + 4) * 6, 6, 6);
    }
  });
}

export function showOwnerCheck(root, prompt, done, io, recovery = false) {
  const { checkOwner, logout, whoami } = io;
  const setup = prompt.step === "enroll", link = prompt.step === "link";
  const fields = setup
    ? screen(root, "Account setup · 1 of 2", "Protect your workspace",
        "Open your authenticator app, add an account and scan this code. Enter the six digits the app shows for AMC.")
    : link ? screen(root, "Account setup", "Link your authenticator",
        "Ask the person who runs this workspace for a private setup code. It expires in ten minutes.")
    : recovery ? screen(root, "Account recovery", "Link a new device",
        "Enter one saved recovery code. This signs out your other sessions and turns off your old authenticator.")
    : screen(root, "Sign in", "Check your authenticator", "Enter the six digits your authenticator app shows for AMC.");
  fields.innerHTML = `${setup ? `<canvas id="ownerQr" role="img" aria-label="Scan with an authenticator app"></canvas>
        <details><summary id="ownerManual">Can’t scan? Enter a setup key</summary>
          <p>In your authenticator, choose a time-based key. Name the account AMC.</p>
          <code id="ownerManualKey"></code></details>` : ""}
    ${link ? '<details><summary>I run this workspace</summary><p>In the workspace folder, run this command and enter the code it gives you.</p><code id="ownerLinkCommand"></code></details>' : ""}
    <form id="ownerForm" method="post">
      <label for="ownerCode">${link ? "Setup code" : recovery ? "Recovery code" : "Six-digit code"}</label>
      <input id="ownerCode" required autocomplete="one-time-code" autocapitalize="off" spellcheck="false"
        ${link || recovery ? 'type="password" maxlength="256"' : 'type="text" inputmode="numeric" maxlength="7" pattern="[0-9 ]{6,7}" placeholder="000 000"'}>
      <p id="ownerError" role="alert" hidden></p>
      <button id="ownerContinue" type="submit">${setup || link ? "Continue" : recovery ? "Replace authenticator" : "Sign in"}</button>
    </form>
    ${setup || link ? "" : `<button type="button" class="secondary" id="ownerSwitch">${recovery ? "Use my authenticator" : "Use a recovery code"}</button>`}
    <button type="button" class="secondary" id="ownerCancel">Start sign-in again</button>`;
  if (setup) {
    const canvas = fields.querySelector("#ownerQr");
    drawOwnerQr(canvas, prompt.qr);
    fields.querySelector("#ownerManualKey").textContent = prompt.manualKey.match(/.{4}/g).join(" ");
  }
  if (link) {
    const name = /^[\p{L}\p{N}._-]+$/u.test(prompt.username) ? prompt.username : "<username>";
    fields.querySelector("#ownerLinkCommand").textContent = sharedHost() ?
      "amc host user protect --dir <host-folder> --username " + name : "amc user protect " + name;
  }
  const input = fields.querySelector("#ownerCode"), button = fields.querySelector("#ownerContinue");
  const alert = fields.querySelector("#ownerError");
  fields.querySelector("#ownerCancel").addEventListener("click", async () => {
    await logout().catch(() => {});
    window.location.reload();
  });
  fields.querySelector("#ownerSwitch")?.addEventListener("click", () => showOwnerCheck(root, prompt, done, io, !recovery));
  fields.querySelector("#ownerForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (button.disabled) return;
    const value = input.value.trim();
    input.value = "";
    button.disabled = true;
    alert.hidden = true;
    try {
      const response = await checkOwner(link ? { ownerSetup: value } : recovery ? { recoveryCode: value } : { oneTimeCode: value });
      if (!fields.isConnected) return;
      if (response?.check) {
        const next = await checkOwner();
        if (!next?.step) throw new Error("Setup expired.");
        return showOwnerCheck(root, next, done, io);
      }
      if (!response?.ok || !await whoami()) throw new Error("Sign-in expired.");
      if (setup) backup(root, prompt.recoveryCodes, done);
      else await done();
    } catch (error) {
      alert.hidden = false;
      alert.textContent = error?.status === 429 ? "Too many attempts. Wait a minute before trying again." :
        link || recovery ? "That code did not work. Check it or start sign-in again." :
        "Try the next code from your authenticator. If it still fails, start sign-in again.";
      input.focus();
    } finally { button.disabled = false; }
  });
}
