// The bare frame has no navigation, stop stream or signed-in page loader.
import { apiGet, checkOwner, firstOwnerStatus, lockedPerson, passwordMadeBy, whoami, withBase } from "./api.js";
import { startReady, takeOwnerCode } from "./startCode.js";
import { drawOwnerQr } from "./ownerCheck.js";
import { BOXES, quiet, startBoxes } from "./look/boxes.js";
import { coverActs, coverPerson, startCover } from "./look/cover.js";
import { fill } from "./look/html.js";
import { lightUp } from "./look/light.js";
import { macApp } from "./look/parts/account.js";
import { companySignIns, loginState, problem, refusedBy, remaining } from "./login/facts.js";
import { lockedProblem } from "./login/locked.js";
import { view } from "./login/view.js";
import { acts as own } from "./login/actions.js";

const main = document.getElementById("main");
const status = document.getElementById("status");
const host = /^\/(w|host)\//.test(location.pathname);
const demo = /^\/w\/demo\//.test(location.pathname);
const team = location.pathname.startsWith("/host/"); // the sign-in of a company: it leads to its workspaces
let state = { mac: macApp(), host, demo, team, next: new URLSearchParams(location.search).get("next") };
let busy = false;
const acts = { ...own, "amc-quiet": quiet, "amc-uncover": coverActs["amc-uncover"] };

function say(text) {
  status.textContent = text;
}

function draw(patch) {
  state = { ...state, ...patch };
  say("");
  fill(main, view(state));
  const canvas = document.getElementById("ownerQr");
  if (canvas) drawOwnerQr(canvas, state.prompt.qr);
  const address = document.getElementById("pairQr");
  if (address) address.textContent = location.origin + withBase("/console/login");
  const heading = main.querySelector("h1");
  document.title = ({ workspaces: "Workspaces", locked: "Locked", own: "Your own password" }[state.step] ?? "Sign in") + " · AMC";
  if (state.step === "unavailable") main.querySelector(".w-lock").classList.add("w-unavailable");
  (["locked", "own"].includes(state.step) ? main.querySelector("#givenPass, #loginPass") : heading).focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

const api = { get state() { return state; }, draw, say };

/** The line of the company. Nothing waits for it for long, and without it the page is as it was. */
const ofCompany = () => host || team ? null : Promise.race([apiGet("/auth/organisation").then(({ message }) => message), new Promise((done) => setTimeout(done, 2000, null))]).catch(() => null);

/** The buttons of the companies on a shared server. Without the list the page is as it was. */
async function ofTeam() {
  const found = companySignIns(await apiGet("/host/api/auth/providers").catch(() => null)), refused = refusedBy(location.hash, found.companies);
  if (/^#(refused|unopened)=/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  return { ...found, refused };
}

async function start() {
  document.body.insertAdjacentHTML("beforeend", String(BOXES));
  startBoxes();
  startCover();
  const { redraw } = lightUp(document.querySelector(".world"));
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", redraw);
  draw({ step: "loading" });
  const failed = await startReady;
  if (failed) return draw({ step: failed });
  const code = takeOwnerCode(), company = ofCompany();
  const me = await whoami();
  coverPerson(me ?? { username: lockedPerson() ?? "" });
  if (lockedPerson()) return draw({ step: passwordMadeBy() ? "own" : "locked", locked: lockedPerson(), madeBy: passwordMadeBy() });
  const full = me && !me.thisComputer, linking = new URLSearchParams(location.search).has("phone"); // from "Add a second step" on the profile
  const prompt = demo || code || (full && !linking) ? null : await checkOwner();
  const setup = demo || host || full || prompt?.step ? "closed" : await firstOwnerStatus();
  const owner = Boolean(code);
  if (team && full) return draw({ step: "workspaces", me, workspaces: (await apiGet("/host/api/workspaces")).workspaces });
  if (team) state = { ...state, ...await ofTeam() };
  const step = loginState({ setup, me, owner, prompt, mac: state.mac });
  draw({ step, me, prompt, owner, company: await company, creating: step === "first" });
  if (owner && step === "first") document.getElementById("firstOwnerCode").value = code;
}

async function press(control) {
  if (busy || !control || !Object.hasOwn(acts, control.dataset.act)) return;
  busy = true;
  control.setAttribute("aria-busy", "true");
  const alert = document.getElementById("ownerError");
  if (alert) alert.hidden = true;
  say("");
  try {
    await acts[control.dataset.act](control, api);
  } catch (error) {
    if (state.owner && state.step === "first" && error?.status === 403) return draw({ step: "linkDone" });
    const message = control.dataset.act === "cancel" ? "AMC could not sign you out. Try again." :
      ["locked", "own"].includes(state.step) ? lockedProblem(error) : problem(state.step, error, !!document.getElementById("loginForgot"));
    if (alert) {
      alert.hidden = false;
      alert.textContent = message;
      const length = document.getElementById("w-len");
      if (length) length.textContent = remaining(0);
      main.querySelector("#givenPass, #ownerCode, #loginPass")?.focus();
    } else say(message);
  } finally {
    control.removeAttribute("aria-busy");
    busy = false;
  }
}

function onInput({ target }) {
  if (target.id === "ownerKept") document.getElementById("ownerConfirm").disabled = !target.checked;
  if (target.id === "ownerCode" && target.inputMode === "numeric") {
    target.value = target.value.replace(/\D/g, "").slice(0, 6);
    const count = 16 + Math.round(16 * target.value.length / 6);
    main.querySelectorAll(".tk").forEach((tick, i) => tick.classList.toggle("done", i < count));
  }
  const length = document.getElementById("w-len");
  if (length && target.id === "loginPass") length.textContent = remaining(target.value.length);
  if (state.step === "first" && target.id === "loginUser") document.getElementById("w-name").textContent = target.value.trim() || "Your name";
}

document.addEventListener("click", event => { void press(event.target.closest("button[data-act]")); });
document.addEventListener("submit", event => { event.preventDefault(); void press(event.target); });
main.addEventListener("input", onInput);
window.addEventListener("pagehide", () => {
  state = {};
  main.replaceChildren();
});
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
void start().catch(error => draw({ step: error?.status === 429 ? "limited" : "unavailable" }));
