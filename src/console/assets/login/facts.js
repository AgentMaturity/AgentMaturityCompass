import { loginFailureText } from "../loginView.js";

/** @returns {string} A link can open the form only while Studio offers setup. */
export function loginState({ setup, prompt, owner, me, mac } = {}) {
  if (prompt?.step) return ["code", "enroll", "link"].includes(prompt.step) ? prompt.step : "unavailable";
  if (setup === "creating" || setup === "desktop-restart") return setup;
  if (owner) return ["command", "terminal-code"].includes(setup) ? "first" : "linkDone";
  if (me && !me.thisComputer) return "signed";
  if (setup === "terminal-code") return "first";
  if (me?.thisComputer) return me.account ? "password" : "computer";
  return setup === "command" && !mac ? "command" : "password";
}

/** The companies people may sign in with on a shared server. The address is made here from the id. One that the answer names is never followed. */
export function companySignIns(answer) {
  const rows = Array.isArray(answer?.providers) ? answer.providers : [];
  const companies = rows.filter(row => /^[A-Za-z0-9-]{1,64}$/.test(row?.id) && ["OIDC", "SAML"].includes(row.type) && typeof row.displayName === "string" && row.displayName.trim())
    .map(({ id, type, displayName }) => ({ id, name: displayName.trim().slice(0, 80), href: `/host/api/auth/${type.toLowerCase()}/${id}/login` }));
  return { companies, onlyCompany: companies.length > 0 && answer.localAuth?.passwordLoginEnabled === false };
}

/** What to say after a company sent somebody back. The name comes from the list, never from the address. */
export function refusedBy(hash, companies) {
  const [, what, id] = /^#(refused|unopened)=([A-Za-z0-9-]{0,64})$/.exec(hash) ?? [];
  if (!what) return "";
  const name = companies.find(one => one.id === id)?.name ?? "your company";
  return what === "refused" ? `${name === "your company" ? "Your company" : name} did not let you in here. Ask whoever looks after your accounts.`
    : `AMC could not open the sign-in of ${name}. Try again later, or ask whoever looks after this server.`;
}

/** @returns {string} */
export function accountName(me) {
  return me?.thisComputer && me.account === false ? "You, on this computer (no account yet)" : me?.username || "You";
}

/** @returns {string} */
export function commandName(username) {
  return typeof username === "string" && /^[\p{L}\p{N}._@][\p{L}\p{N}._@-]*$/u.test(username) ? username : "<username>";
}

/** @returns {string} */
export function setupCommand(username, host) {
  const name = commandName(username);
  return host ? "amc host user protect --dir <host-folder> --username " + name : "amc user protect " + name;
}

/** @returns {string} */
export function remaining(length) {
  if (!length) return "At least 12 characters.";
  if (length >= 12) return "Long enough.";
  return `${12 - length} more ${length === 11 ? "character" : "characters"}.`;
}

const tooMany = "Too many attempts. Wait a minute before trying again.";
/** AMC writes down who signs in, and it signs that. Without its passphrase it lets nobody in. */
export const noPassphrase = "AMC holds no passphrase now, so nobody can sign in. Whoever started AMC stops it and starts it again with: amc up";

/** @returns {string} Only known replies. A server response could contain a credential. */
export function problem(step, error, help = true) {
  if (error?.status === 429) return tooMany;
  if (error?.code === "SECOND_STEP_LOST") return "AMC cannot check your second step. Ask an owner to take it off.";
  if (error?.code === "VAULT_LOCKED") return noPassphrase;
  if (error?.status >= 500) return "AMC could not finish that step. Try again in a moment.";
  if (step === "first") return "Check the setup code and username. Choose a password different from your name, with at least 12 characters.";
  if (step === "link" || step === "recovery") return "That code did not work. Check it or start sign-in again.";
  if (step === "code" || step === "enroll") return "Try the next code from your authenticator. If it still fails, start sign-in again.";
  if (error?.message === "invalid credentials") return loginFailureText(error.message, help);
  if (error?.message?.includes("users config missing")) return "There is no account yet. Type amc account in the terminal.";
  if (error?.message?.includes("pairing required")) return "Open Advanced and enter the pairing code from an owner.";
  if (error?.message?.includes("signature invalid")) return "AMC could not check the list of accounts. Ask an owner to check the workspace.";
  if (error?.status === 409) return "The sign-in changed. Start sign-in again.";
  if (error?.message === "local password login disabled by identity policy") return "Password sign-in is off. Ask the host administrator how to sign in.";
  if (error?.message === "membership required") return "Ask the host administrator for access to this workspace.";
  return "AMC could not sign you in. Check your details and try again.";
}

export const recoveryCode = "A recovery code is one of the eight codes you saved when you linked your phone. You can use it once.";
