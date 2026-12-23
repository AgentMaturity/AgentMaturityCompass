import { apiGet, apiPost, checkOwner, login, logout, setAdminToken, whoami } from "../api.js";
import { safeNextPage } from "../loginView.js";
import { copy, shut } from "../look/boxes.js";
import { showAccount } from "../look/parts/account.js";

function finish() {
  const next = safeNextPage(new URLSearchParams(location.search).get("next"));
  location.replace("./" + (next ?? "home"));
}

const sameName = (name, expected) => typeof name === "string" && !!expected &&
  name.normalize().toLowerCase() === expected.normalize().toLowerCase();

async function nextCheck(api, username, patch = {}) {
  const prompt = await checkOwner();
  if (!sameName(prompt?.username, username) || !["code", "link", "enroll"].includes(prompt?.step)) return api.draw({ step: "unavailable", prompt: null });
  api.draw({ ...patch, prompt, step: prompt.step });
}

async function signIn(form, api) {
  const username = form.elements.username.value.trim();
  const password = form.elements.password.value;
  const setupCode = form.elements.setupCode?.value.trim();
  const pairingCode = form.elements.pairingCode?.value.trim();
  form.elements.password.value = "";
  if (form.elements.pairingCode) form.elements.pairingCode.value = "";
  if (form.elements.setupCode) form.elements.setupCode.value = "";
  if (api.state.step === "first" && !setupCode) return api.draw({ step: "linkDone" });
  let created = false;
  const onCreated = () => {
    created = true;
  };
  try {
    const response = await login({ username, password, setupCode, pairingCode, onCreated });
    if (response?.check) return await nextCheck(api, username);
    if (!response?.userId || response.thisComputer || !sameName(response.username, username)) return api.draw({ step: "unavailable" });
  } catch (error) {
    if (error.code === "ACCOUNT_CHANGED") return api.draw({ step: "unavailable" });
    if (created) return api.draw({ step: "created" });
    if (setupCode && (!error.status || error.status >= 500 || error.code === "INVALID_RESPONSE"))
      return api.draw({ step: "uncertain" });
    if (api.state.owner && error.status !== 403) return api.draw({ step: "retrySetup" });
    throw error;
  }
  finish();
}

async function confirm(form, api) {
  const { step, prompt } = api.state;
  const value = form.elements.ownerCode.value.trim();
  form.elements.ownerCode.value = "";
  const response = await checkOwner(step === "link" ? { ownerSetup: value } :
    step === "recovery" ? { recoveryCode: value } : { oneTimeCode: value });
  if (response?.check) return nextCheck(api, prompt.username, { replacing: step === "recovery" });
  if (response?.ok !== true) return api.draw({ step: "unavailable", prompt: null });
  const me = await whoami();
  if (!me?.userId || me.thisComputer || me.username !== prompt.username ||
      (response.user && response.user.userId !== me.userId)) return api.draw({ step: "unavailable", prompt: null });
  if (step === "enroll") {
    return api.draw({ step: "backup", me, prompt: { username: me.username }, codes: prompt.recoveryCodes });
  }
  finish();
}

async function admin(form, api) {
  setAdminToken(form.elements.adminToken.value.trim());
  form.elements.adminToken.value = "";
  try {
    await apiGet("/status");
    finish();
  } catch {
    setAdminToken(null);
    api.say("AMC did not accept the admin token. Check it and try again.");
  }
}

async function pair() {
  const out = document.getElementById("authOut");
  try {
    const created = await apiPost("/pair/create", { ttlSeconds: 600 });
    out.textContent = `Pairing code: ${created.code}. Expires ${new Date(created.expiresTs).toLocaleString()}.`;
  } catch {
    out.textContent = "AMC could not create a pairing code. Sign in as an owner and check that LAN mode is on.";
  }
}

/** @type {Record<string, Function>} */
export const acts = {
  login: signIn, check: confirm, admin, pair,
  keep: (_, api) => showAccount("Keep my work", api.state.me),
  "amc-shut": shut,
  reload: () => location.reload(),
  async cancel() {
    await logout();
    location.reload();
  },
  peek(button) {
    const field = document.getElementById("loginPass");
    const show = field.type === "password";
    field.type = show ? "text" : "password";
    button.textContent = show ? "Hide it" : "Show it";
  },
  switchCode(_, api) {
    api.draw({ step: api.state.step === "code" ? "recovery" : "code" });
  },
  async copyKey(_, api) {
    if (await copy(api.state.prompt.manualKey)) api.say("Copied. Add it in your app as a new code.");
  },
  async copyAll(_, api) {
    if (await copy(api.state.codes.join("\n"))) api.say("Copied the recovery codes.");
  },
  finish(_, api) {
    if (!document.getElementById("ownerKept").checked) return;
    api.draw({ codes: [], step: "loading" });
    finish();
  }
};
