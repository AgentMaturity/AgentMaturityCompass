import { apiGet, apiPost, checkOwner, login, logout, setAdminToken, whoami } from "../api.js";
import { safeNextPage } from "../loginView.js";
import { copy, shut } from "../look/boxes.js";
import { showAccount } from "../look/parts/account.js";

function finish() {
  const next = safeNextPage(new URLSearchParams(location.search).get("next"));
  location.replace("./" + (next ?? "home"));
}

async function nextCheck(api, patch = {}) {
  const prompt = await checkOwner();
  if (!["code", "link", "enroll"].includes(prompt?.step)) return api.draw({ step: "unavailable", prompt: null });
  api.draw({ ...patch, prompt, step: prompt.step });
}

async function signIn(form, api) {
  const username = form.elements.username.value.trim();
  const password = form.elements.password.value;
  const setupCode = form.elements.setupCode?.value.trim();
  const pairingCode = form.elements.pairingCode?.value.trim();
  if (api.state.step === "first" && !setupCode) return api.draw({ step: "linkDone" });
  form.elements.password.value = "";
  if (form.elements.pairingCode) form.elements.pairingCode.value = "";
  let created = false;
  const onCreated = () => {
    created = true;
    form.elements.setupCode.value = "";
  };
  try {
    const response = await login({ username, password, setupCode, pairingCode, onCreated });
    if (response?.check) return await nextCheck(api);
    if (!response?.userId || response.thisComputer) return api.draw({ step: "unavailable" });
  } catch (error) {
    if (created) return api.draw({ step: "created" });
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
  if (response?.check) return nextCheck(api, { replacing: step === "recovery" });
  if (!response?.ok) return api.draw({ step: "unavailable" });
  const me = await whoami();
  if (!me?.userId || me.thisComputer || me.username !== prompt.username) return api.draw({ step: "unavailable" });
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
