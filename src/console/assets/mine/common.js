import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { lede } from "../look/parts/facts.js";
import { chatRole, keepsAboutYou } from "../self/facts.js";
import { issue, locked, workspace } from "../self/reads.js";

export const get = path => apiNativeRequest("/api/v1/" + path, { signal: AbortSignal.timeout(60000) });
export const change = (api, path, body, method = "POST") =>
  apiNativeRequest("/api/v1/" + path, { body, method, nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(60000) });

export function problem(error) {
  if (error.code === "SKILL_UNKNOWN") return "This skill is not here any more. Open the list again.";
  if (error.code === "PASTED_TOO_LONG") return "This is too long. Paste less at once, up to 200,000 characters.";
  if (error.status === 413) return "This is too long for AMC. Shorten it and try again.";
  if (error.code === "READ_ONLY") return locked;
  if (/^(SKILL_|HOOKS_|ADDON_|BRING_|FILE_|MCP_|VAULT_LOCKED|OWNER_HERE|FOLDER_|ALREADY_|LINE_|PLAN_|CHAT_|ASK_|PASSWORD_|TOO_MANY_|TOO_MUCH_|IDENTIFIER_|LIST_CHANGED|NO_ACCESS|DAMAGED|NOT_ALLOWED|BUSY|AGENT_|NO_PERSON|INPUT_INVALID)/.test(error.code)
    && error.message) return error.message;
  return issue(error);
}

export async function loadMine(me, page, read) {
  if (!me) return { signedOut: true };
  if (me.thisComputer && !(page === "about-you" && keepsAboutYou(me)) || !me.nativeCsrfToken || ["local-demo", "bootstrap-admin"].includes(me.userId)) return { account: true };
  if (!["about-you", "folder-instructions"].includes(page) && !me.roles.includes("OWNER")) return { denied: true, instead: chatRole(me) };
  try {
    const [data, settings] = await Promise.all([read(), workspace()]);
    return { ...data, failure: "", readOnly: !!(settings.readOnly || settings.denied), now: Date.now(), at: Date.now() };
  } catch (error) {
    if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
    return { failure: problem(error), recovery: error.code === "CATALOG_RECOVERY_ONLY" };
  }
}

export function unavailable(s, title) {
  if (s.loading || s.signedOut) return html`<h1>${title}</h1><p role="status">${s.loading ? "One moment." : "You are signed out."}</p>`;
  if (s.denied || s.account) return html`${lede(title, s.account ? "Sign in with your own account."
    : title === "Skills" ? "An owner looks after the skills." : title === "Hooks" ? "An owner looks after the hooks." : title === "Add-ons" ? "An owner looks after the add-ons." : title === "Rules for an organisation" ? "An owner writes the draft." : "Only an owner can bring things over.")}
    <div class="actions" data-lamp>${s.account ? btn("Sign in", { to: "./login", go: true }) :
      s.instead ? btn(s.instead.label, { to: s.instead.to, go: true }) : btn("Type / in Chat to use a ready skill", { to: "./chat", go: true })}</div>`;
  if (s.failure) return html`${lede(title, "AMC could not open this.", s.failure)}
    <div class="actions" data-lamp>${btn(s.recovery ? "Check the change" : title === "Skills" ? "Open Skills" : "Try again",
      { to: s.recovery ? "./a4" : title === "Skills" ? "./skills" : undefined, act: "amc-again", go: true })}</div>`;
  return null;
}
export const notice = s => html`${s.readOnly && html`<p role="alert">${locked}</p>`}
  ${s.result && html`<p data-result role="status">${s.result}</p>`}`;

/**
 * A redraw replaces the original control. Keep a pending write exclusive across redraws too. `lock`: the word in the state
 * that keeps it so. A long wait that changes nothing has its own, so that the other buttons still work.
 * @template {string} Name
 * @param {Record<Name, Function>} actions
 * @returns {Record<Name, (value: string, control: unknown, api: unknown) => Promise<void>>}
 */
export function writes(actions, lock = "busy") {
  return Object.fromEntries(Object.entries(actions).map(([name, act]) => [name, async (value, control, api) => {
    if (api.state[lock] || api.state.readOnly || !api.me) return;
    api.set({ [lock]: true });
    api.quiet?.(); // what went wrong before belongs to the try before
    try {
      await act(value, control, api);
    } catch (error) {
      if (error.code === "ACCOUNT_NEEDED") throw error;
      if (error.status !== 401) api.toast(problem(error), { stay: true });
    } finally { api.set({ [lock]: false }); }
  }]));
}
