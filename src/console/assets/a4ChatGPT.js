// The browser receives model names and a short-lived authorization link. Tokens stay in Studio.
import { esc } from "./a4View.js";

const button = (text, action, secondary = false) => `<button type="button" data-plan="${action}"${secondary ? ' class="secondary"' : ""}>${text}</button>`;
const info = "Use an eligible ChatGPT plan on this computer. Sign in with OpenAI. Signing in does not give AMC your old chats.";
const labels = {
  denied: "Sign-in was cancelled. Nothing was sent to a model.",
  expired: "That sign-in link expired. Start again to get a fresh link.",
  failed: "The account could not be verified. Try again with the same account or connect a different one.",
  unavailable: "This account did not allow plan use. Check your OpenAI settings or use an API key."
};

export function mountChatGPT(post, previous, { savedTask = false } = {}) {
  const host = document.getElementById("trialPlan");
  if (!host) return;
  const submit = host.closest("form").querySelector("button[type=submit]");
  const call = (action, keep) => post("/api/v1/a4/connections/chatgpt", { action, ...(keep === undefined ? {} : { keep }) });
  let revision = 0, url = null;
  function render(html, ready = false) {
    host.innerHTML = html;
    submit.disabled = !ready;
  }
  async function update(action) {
    const stamp = ++revision;
    const current = () => host.isConnected && stamp === revision;
    const keep = action === "connect" || action === "different" ? host.querySelector("[data-keep]")?.checked === true : undefined;
    if (action !== "status") render('<p role="status">Checking your connection…</p>');
    try {
      const data = await call(action, keep);
      if (!current()) return;
      if (data.state === "waiting") {
        if (data.authorizeUrl) {
          const signIn = new URL(data.authorizeUrl);
          if (signIn.origin !== "https://auth.openai.com" || signIn.pathname !== "/api/accounts/authorize" ||
              signIn.username || signIn.password) throw new Error("Sign-in link unavailable.");
          url = signIn.href;
        }
        if (!host.querySelector('[data-plan="disconnect"]')) render(`
          <p>${info} Return here when you finish. This link expires in five minutes.</p>
          ${url ? `<p><a class="button" rel="noopener noreferrer" target="_blank" href="${esc(url)}">Continue with ChatGPT</a></p>` :
            "<p>Finish signing in in the tab you opened.</p>"}
          ${button("Cancel sign-in", "disconnect", true)}`);
        setTimeout(() => { if (current()) void update("status"); }, 2000);
        return;
      }
      url = null;
      if (data.state === "connected") {
        render('<p role="status">Loading your available models…</p>' + button("Disconnect", "disconnect", true));
        const catalog = await call("models");
        if (!current()) return;
        if (catalog.revoked === false) throw new Error("Disconnected locally. OpenAI did not confirm revocation. Disconnect AMC in ChatGPT settings.");
        if (!catalog.models?.length) throw new Error("No models are available for this account.");
        render(`<p>${catalog.renews ? "You stay signed in on this computer." : "Lasts at most one hour."} Running a task uses this account’s plan allowance.</p>
          ${catalog.notice ? `<p role="status">${esc(catalog.notice)}</p>` : ""}
          <input type="hidden" name="connection" value="chatgpt">
          <label for="trialModel">Model</label><select name="Model" id="trialModel" required>
          ${catalog.models.map(item => `<option value="${esc(item.id)}"${previous === item.id ? " selected" : ""}>${esc(item.name)}</option>`).join("")}
          </select><p>${button("Disconnect", "disconnect", true)}</p>`, true);
        return;
      }
      const message = data.revoked === false ? "Disconnected here. OpenAI did not confirm revocation. Disconnect the app in ChatGPT settings too." :
        data.revoked === true ? "Disconnected from ChatGPT." : labels[data.state];
      render(`${message ? `<p role="status">${esc(message)}</p>` : ""}${data.notice ? `<p role="status">${esc(data.notice)}</p>` : ""}<p>${info}</p>
        <label class="a4-storage-confirm"><input type="checkbox" data-keep checked> Keep me signed in on this computer.</label>
        <div class="try-actions">${button("Connect ChatGPT", "connect")}${button("Use another account", "different", true)}</div>`);
    } catch (error) {
      if (!current()) return;
      render(`<p role="alert">${esc(error.message || "This connection is unavailable.")}</p>
        ${button("Try again", "status")} ${button("Disconnect", "disconnect", true)}`);
    }
  }
  host.addEventListener("click", event => {
    const action = event.target.closest("[data-plan]")?.dataset.plan;
    if (action) void update(action);
  });
  if (savedTask) {
    // Even a model list can refresh an account token. Reading history needs neither.
    render("<p>Check your connection to run this task again. You can review earlier runs without signing in to ChatGPT.</p>" +
      button("Check ChatGPT connection", "status"));
    return;
  }
  submit.disabled = true;
  void update("status");
}
