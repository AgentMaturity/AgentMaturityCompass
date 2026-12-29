import { canName, askName, signature } from "../self/signature.js";
import { apiGet, apiNativeRequest, apiPost } from "../api.js";
import { btn } from "../look/kit.js";
import { fill, html } from "../look/html.js";
import { passwordSavedText } from "../ownerNotices.js";
import { owner, rolesOf } from "../self/facts.js";
import { close } from "../self/parts.js";
import { issue, houseRules, stale, stillHere, workspace } from "../self/reads.js";
import { dayWords, endOfDay, lasting, password, signInName } from "./facts.js";
import { answers, editRoles, ends, forAgents, instructions, invite, more, named, rename, reset, stepOff, ticket } from "./forms.js";

const show = (api, label, content) => api.show(content, { label, look: "ask" });
const person = (api, name) => api.state.users.find(p => p.username === name);
const tried = new WeakMap();
const ANSWERED = ["DAY_REFUSED", "NO_ACCOUNT", "OWNER_REMAINS", "SAME_PERSON", "ACCOUNT_ENDED", "ANSWERS_ALREADY", "RIGHT_THERE", "NOTHING_LENT", "NO_NAME_YET", "SAME_NAME"];
const SIGN_IN_RULES = "/api/v1/account/sign-in-rules";

export async function refresh(api, me = api.state.me, safe = () => true) {
  const see = api.me.roles.includes("OWNER");
  const [response, settings, report, signIn] = await Promise.all([
    see ? apiGet("/users").catch(error => ({ status: error.status })) : null, workspace(), houseRules(),
    see && !api.state.shared ? apiNativeRequest(SIGN_IN_RULES).catch(() => null) : null
  ]);
  if (api.state.signedOut || !safe()) return;
  if ([401, 403].includes(response?.status)) {
    api.shut();
    return api.draw({ users: null, loading: false, readOnly: true, signedOut: response.status === 401,
      problem: "Your sign-in or role changed. Open this page again." });
  }
  const valid = Array.isArray(response?.users) && response.users.every(p => typeof p?.username === "string" &&
    Array.isArray(p.roles) && ["ACTIVE", "REVOKED"].includes(p.status));
  if (see && !valid && api.state.users) return api.draw({ stale: stale(api.state.at), readOnly: true, problem: "Open this page again before making changes." });
  api.draw({ me, signIn, loading: false, at: Date.now(), users: valid ? response.users : null, count: settings?.start?.people,
    disabled: settings?.unavailable, policy: report?.approvals, readOnly: Boolean(settings?.readOnly || settings?.denied),
    problem: settings?.denied ? "AMC cannot check your access. Open this page again." : "", stale: "" });
}

function explain(error) {
  if (ANSWERED.includes(error.code) || /within a year|uses this name|hidden marks/.test(error.message)) return error.message;
  if (error.code === "OWN_PHONE_FIRST") return "Link your own phone first.";
  if (error.code === "NAME_TAKEN") return "That name is taken. Choose another name.";
  if (error.code === "A4_USER_DISABLED") return "This name was used before and cannot be used again. Choose another one.";
  if (error.code === "INPUT_INVALID") return "Use 2 to 64 letters, digits, dots, dashes or underscores. Start with a letter or digit.";
  if (/no active OWNER/.test(error.message)) return "This is the last owner. Make another owner first.";
  if (/did not accept that code/.test(error.message)) return "AMC did not accept that code. Try the next one from your phone.";
  if (error.status === 400) return "Check the sign-in name, roles and password. Use at least 12 characters for a password.";
  if (error.status === 409) return "The account changed. Check the list before trying again.";
  return issue(error);
}

/** The day in the form as the last moment of it. Undefined: none was chosen. */
const chosenDay = fields => fields.get("until") ? endOfDay(fields.get("until")) : undefined;

/** Somebody with a last day is most often an auditor on a visit, so that role comes first until a person chooses one. */
function auditorFirst(api, content, label, auditor, other) {
  show(api, label, content);
  const day = document.getElementById("yDay"), role = document.getElementById(auditor);
  let chosen = false;
  role.form.addEventListener("change", ({ target }) => {
    if (["role", "roles"].includes(target.name)) chosen = true;
    if (target === day && day.value && !chosen) { document.getElementById(other).checked = false; role.checked = true; }
  });
  const agents = document.getElementById("yAgents");
  if (api.state.users.filter(row => row.status === "ACTIVE").length > 1) return;
  fill(agents, forAgents());
  void apiNativeRequest("/api/v1/a4/inbox").then(({ items }) => { if (agents.isConnected) fill(agents, forAgents(items)); }, () => null);
}

async function create(_, form, api) {
  const fields = new FormData(form), endsTs = chosenDay(fields);
  const username = fields.get("username").trim();
  if (!username) return api.toast("Type the name first.");
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(username)) return api.toast(explain({ code: "INPUT_INVALID" }));
  const fullName = fields.get("display").trim() || undefined;
  const workspaceRoles = { both: ["APPROVER","AUDITOR"], operator: ["OPERATOR"], audit: ["AUDITOR"], look: ["VIEWER"] }[fields.get("role")] ?? ["APPROVER"];
  const signature = JSON.stringify([username, fullName, workspaceRoles, endsTs]);
  const again = tried.get(form)?.signature === signature;
  const clientRequestId = again ? tried.get(form).clientRequestId : crypto.getRandomValues(new Uint8Array(16)).join("-");
  tried.set(form, { signature, clientRequestId });
  const result = await apiNativeRequest("/api/v1/a4/people", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken,
    body: { username, fullName, workspaceRoles, endsTs, clientRequestId } });
  if (api.state.signedOut) return;
  if (!result.firstPassword) {
    await refresh(api);
    return api.toast(again ? "The account is there but its first password did not reach this page. Set a new one on this page."
      : html`There is already someone called ${named(username)}.`, { stay: true });
  }
  const address = new URL("./login", location.href).href;
  show(api, "The first password", ticket(result, undefined, address));
  const locationBox = document.getElementById("inviteAddress");
  void api.state.addressCheck.then(devices => {
    if (locationBox?.isConnected) fill(locationBox, instructions(devices, address));
  });
  const name = named(result.user.fullName || username);
  const next = workspaceRoles.includes("OPERATOR") ? "They can sign in and open Chat."
    : workspaceRoles.includes("VIEWER") ? "They can sign in and look around." : html`Add ${name} to a job for plans and sign-offs.`;
  api.set({ selected: username, message: html`${name} is invited. ${next}` });
  await refresh(api);
}

async function savePassword(name, form, api) {
  const step = form.querySelector("#phoneStep"), field = form.querySelector("#newPassword"), code = form.querySelector("#phoneCode");
  if (field.value.length < 12) return api.toast("Use at least 12 characters.");
  if (step.hidden) {
    step.hidden = false;
    field.type = "password";
    form.querySelector('[data-act="reveal"]').textContent = "Show";
    form.querySelector('[type="submit"]').textContent = "Save the new password";
    return code.focus();
  }
  const oneTimeCode = code.value.replace(/\s/g, "");
  if (!/^\d{6}$/.test(oneTimeCode)) return api.toast("Type the six numbers from your phone.");
  const body = { username: name, password: field.value, oneTimeCode };
  field.value = code.value = "";
  await apiPost("/users/password", body);
  api.shut();
  api.set({ message: named(passwordSavedText(name, person(api, name).roles.includes("OWNER"))) });
  await refresh(api);
}

async function saveRoles(name, form, api) {
  const fields = new FormData(form), roles = fields.getAll("roles");
  const username = name || fields.get("username").trim();
  if (!/^[\p{L}\p{N}._@-]{1,64}$/u.test(username)) return api.toast("Use 1 to 64 letters, digits, dots, dashes, underscores or @.");
  if (!roles.length) return api.toast("Choose at least one role.");
  if (!name && api.state.users.some(row => row.username.toLowerCase() === username.toLowerCase())) return api.toast("That name is taken. Choose another.");
  const fullName = fields.get("fullName")?.trim() || undefined, endsTs = chosenDay(fields);
  const key = JSON.stringify([username, fullName, roles, endsTs]);
  if (form.dataset.review !== key) {
    form.dataset.review = key;
    const button = form.querySelector('[type="submit"]');
    fill(button, html`${name ? "Replace roles for" : "Add"} ${named(fullName ? `${fullName} (${username})` : username)} with ${rolesOf(roles)}${name ? " and end all their sign-ins" : endsTs ? ` until ${dayWords(endsTs)}` : ""}`);
    api.say(button.textContent);
    return;
  }
  const body = name ? { username, roles } : { username, fullName, roles, endsTs, password: fields.get("password") };
  if (!name) form.querySelector("#addPass").value = "";
  const { lentEnded } = await apiPost(name ? "/users/roles" : "/users/add", body);
  api.shut();
  api.set({ message: html`${named(username)} now has these roles. ${rolesOf(roles)}.${lentEnded && html` The lent rights of ${named(username)} ended with it.`}`, selected: username });
  await refresh(api);
}

const saveRule = (api, body) => apiNativeRequest(SIGN_IN_RULES, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body });

/** Saves when an account ends or who answers, and shows the new list. */
async function saveTimes(api, what, body, message) {
  await apiNativeRequest(`/api/v1/account/${what}`, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body });
  api.shut();
  api.set({ message });
  await refresh(api);
}

const write = action => async (name, form, api) => {
  if (!owner(api.me) || api.state.signedOut || api.state.readOnly || api.state.saving) return;
  api.set({ saving: true });
  try {
    if (await stillHere(api) && form?.isConnected !== false) await action(name, form, api);
  } catch (error) {
    if (error.status === 401) return api.shut();
    if (error.code === "REQUEST_CONFLICT") tried.delete(form);
    api.toast(explain(error), { stay: true });
    if (!error.status || error.status >= 500 || [403,409].includes(error.status)) await refresh(api);
  } finally {
    api.set({ saving: false });
  }
};

export const acts = {
  who(name, _, api) {
    api.draw({ selected: name, message: "" });
    api.say(`${name}. ${rolesOf(person(api, name).roles)}`);
  },
  ...signature,
  saveName(next, form, api) {
    return signature.saveName(next, form, api, () => acts.openInvite(null, null, api));
  },
  hours: write(async (hours, _, api) => {
    const signIn = await saveRule(api, { hours: Number(hours) });
    api.draw({ signIn, message: `Nobody stays signed in longer than ${lasting(signIn.hours)}.${signIn.hours > 24 ? " Tell the others about Lock after in their settings: AMC then locks when nobody is there." : ""}` });
  }),
  stepRule(who, _, api) {
    if (who === (api.state.signIn.secondStep ? "all" : "owners")) return;
    if (who === "owners") return acts.stepOwners(who, null, api);
    api.ask("Everybody needs a second step?", "All who have no phone linked are signed out now. At the next sign-in AMC shows them a picture to scan with their phone. Tell them first.",
      html`${btn("Ask everybody for it", { act: "stepAll" })}${close("Not now")}`);
  },
  stepAll: write(async (_, __, api) => {
    const signIn = await saveRule(api, { secondStep: true });
    api.shut();
    api.draw({ signIn, message: "Everybody needs a second step from now on." });
  }),
  stepOwners: write(async (_, __, api) => {
    const signIn = await saveRule(api, { secondStep: false });
    api.draw({ signIn, message: "Only owners need a second step now. Whoever linked a phone goes on using it." });
  }),
  stepOff: (name, _, api) => show(api, "Take the second step off", stepOff(name)),
  saveStepOff: write(async (username, form, api) => {
    const code = form.querySelector("#phoneCode"), oneTimeCode = code.value.replace(/\s/g, "");
    if (!/^\d{6}$/.test(oneTimeCode)) return api.toast("Type the six numbers from your phone.");
    code.value = "";
    await apiNativeRequest("/api/v1/account/second-step/off", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { username, oneTimeCode } });
    api.shut();
    api.set({ message: html`${named(username)} has no second step any more. Every sign-in of ${named(username)} has ended.` });
    await refresh(api);
  }),
  rename: (name, _, api) => show(api, "Name for signatures", rename(person(api, name))),
  saveRename: write(async (username, form, api) => {
    const code = form.querySelector("#phoneCode"), oneTimeCode = code.value.replace(/\s/g, ""), fullName = form.querySelector("#newFullName").value.trim();
    if (!fullName) return api.toast("Type the name first.");
    if (!/^\d{6}$/.test(oneTimeCode)) return api.toast("Type the six numbers from your phone.");
    code.value = "";
    const saved = await apiNativeRequest("/api/v1/account/name-for-signatures", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { username, fullName, oneTimeCode } });
    api.shut();
    api.set({ message: html`${named(username)} signs as ${named(saved.fullName)} from now on.` });
    await refresh(api);
  }),
  more(name, _, api) {
    const active = api.state.users.filter(p => p.status === "ACTIVE");
    show(api, name, more(person(api, name), { mine: name === api.me.username, away: active.filter(p => p.lent?.for === name) }));
  },
  ends: (name, _, api) => show(api, "Last day", ends(person(api, name))),
  saveEnds: write(async (username, form, api) => {
    const endsTs = chosenDay(new FormData(form));
    if (!endsTs) return api.toast("Choose a day first.");
    await saveTimes(api, "ends", { username, endsTs }, html`The account of ${named(username)} ends after ${dayWords(endsTs)}.`);
  }),
  endsNever: write((username, _, api) => saveTimes(api, "ends", { username, endsTs: null }, html`The account of ${named(username)} does not end by itself any more.`)),
  answers: (name, _, api) => show(api, "Who answers", answers(person(api, name), api.state.users.filter(p => p.status === "ACTIVE" && p.username !== name && !p.roles.includes("OWNER")))),
  saveAnswers: write(async (away, form, api) => {
    const fields = new FormData(form), username = fields.get("who"), untilTs = chosenDay(fields);
    if (!untilTs) return api.toast("Choose a day first.");
    await saveTimes(api, "lent", { username, roles: fields.get("roles").split(","), untilTs, for: away }, html`${named(username)} answers for ${named(away)} until ${dayWords(untilTs)}.`);
  }),
  lentEnd: write((username, _, api) => saveTimes(api, "lent", { username, end: true }, html`${named(username)} has only the own rights again.`)),
  invite(_, button, api) {
    if (canName(api.state.me) && api.state.users.filter(row => row.status === "ACTIVE").length === 1) return askName(api, true);
    acts.openInvite(null, button, api);
  },
  openInvite(_, button, api) {
    auditorFirst(api, invite(), "Invite someone", "auditor", "approver");
    const login = document.getElementById("yLogin");
    let edited = false;
    login.addEventListener("input", () => { edited = Boolean(login.value); });
    document.getElementById("yName").addEventListener("input", e => {
      if (!edited) login.value = signInName(e.target.value).slice(0, 64);
    });
    api.set({ addressCheck: apiNativeRequest("/api/v1/account/network/devices").catch(() => null) });
  },
  create: write(create),
  add: (_, button, api) => auditorFirst(api, editRoles(), "Add a person", "role-AUDITOR", "role-VIEWER"),
  roles: (name, _, api) => show(api, "Change role", editRoles(person(api, name))),
  saveRoles: write(saveRoles),
  reset(name, _, api) {
    show(api, "New password", reset(name));
    document.getElementById("newPassword").value = password();
  },
  reveal(_, button) {
    const field = document.getElementById("newPassword");
    field.type = field.type === "text" ? "password" : "text";
    button.textContent = field.type === "text" ? "Hide" : "Show";
  },
  copyPassword: (_, button, api) => api.copy(document.getElementById("newPassword").value),
  savePassword: write(savePassword),
  async revoke(name, _, api) {
    const last = api.state.users.filter(p => p.status === "ACTIVE").length === 2;
    const agents = last && await apiNativeRequest("/api/v1/a4/inbox").then(({ items }) => items.length > 0, () => false);
    api.ask("Take this person out?", `They can no longer sign in. This cannot be undone. AMC never gives this name to someone else. The records stay.${
      agents ? " The agents you have now go on as they are. The next change of a plan still needs a yes from somebody else." : ""}`,
      html`${btn(html`Take ${named(name)} out`, { act: "remove", val: name })}${close(html`Keep ${named(name)}`)}`);
  },
  remove: write(async (name, _, api) => {
    await apiPost("/users/revoke", { username: name });
    api.shut();
    api.set({ message: html`${named(name)} is out.`, selected: api.me.username });
    await refresh(api);
  })
};
