import { apiGet, apiNativeRequest } from "./api.js";
import { chosenHere } from "./choices.js";
import { plainErrorText } from "./plainError.js";
import { themeChoice } from "./shell.js";
import { readApi } from "./hpKit.js";
import { start } from "./look/frame.js";
import { onReturn, stale } from "./self/reads.js";
import { canMeasure } from "./preferences/facts.js";
import { nameOf } from "./preferences/rows.js";
import { acts, asKept, changed, drawPart, fillIn, followLook, open, placeAt, view } from "./preferences/view.js";

const root = document.documentElement;
const choices = () => ({ theme: themeChoice(root.dataset), depth: root.dataset.depth });

const version = () => apiGet("/api/v1/health").then(v => v.version, () => "");
const configuration = () => readApi("/api/v1/config/status").catch(() => null);
const backup = () => apiGet("/ops/backup/status").catch(() => null);

async function load({ me }) {
  const settings = await apiNativeRequest("/api/v1/settings");
  const state = { me, view: settings, here: me.settings ? {} : chosenHere(), origin: location.origin, ...choices(), version: me.thisComputer ? "" : await version() };
  return { ...state, at: placeAt(state, location.hash), read: Date.now() };
}

/** The setting that the address names comes into view, also when only Pro shows it. */
function goTo(api) {
  const { one } = api.state.at;
  if (!one) return;
  const row = document.getElementById(`${nameOf(one)}-row`);
  if (row?.classList.contains("pro") && api.state.depth !== "pro") root.dataset.depth = "pro";
  row?.focus();
  row?.scrollIntoView({ block: "center" });
}

let went = "";
function mount(main, api) {
  if (api.state.signedOut) return undefined;
  const update = () => {
    api.set(choices());
    if (!api.me?.thisComputer && api.state.depth === "pro" && api.state.config === undefined) {
      api.set({ config: "loading" });
      void configuration().then(config => fillIn(api, { config }));
    }
  };
  const observer = new MutationObserver(() => {
    const { theme, depth } = api.state;
    update();
    if (!api.state.saving && (theme !== api.state.theme || depth !== api.state.depth)) followLook(api);
  });
  observer.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-theme-auto", "data-depth"] });
  update();
  const typed = ({ target }) => { if (target.id === "set-find") { api.set({ typed: target.value }); drawPart(api); } };
  const chose = ({ target }) => { if (target.dataset?.setting) void changed(api, target)?.catch(error => { api.toast(plainErrorText(error), { stay: true }); asKept(target); api.draw(); }); };
  const moved = () => {
    open(api, { at: placeAt(api.state, location.hash), mine: false });
    if (api.state.at.one) return; // goTo went there
    const head = document.getElementById("set-head");
    head.focus({ preventScroll: true });
    head.scrollIntoView({ block: "nearest" });
  };
  // The address does not change when a person comes back from a search to the part where they were.
  const again = ({ target }) => { if (target.closest(".s-parts a")?.hash === location.hash) moved(); };
  // On a phone the parts stand in one line that slides, and a new drawing starts at its left end.
  const parts = main.querySelector(".s-parts"), now = parts.querySelector("[aria-current]");
  if (now) parts.scrollLeft += now.getBoundingClientRect().left - parts.getBoundingClientRect().left - 16;
  main.addEventListener("click", again);
  main.addEventListener("input", typed);
  main.addEventListener("change", chose);
  addEventListener("hashchange", moved);
  if (went !== location.hash) { went = location.hash; goTo(api); }
  // Without an account there are only this person's settings. The server keeps the rest for people with a name.
  if (!api.me?.thisComputer && canMeasure(api.me) && !api.state.fetching && api.state.copy === undefined) {
    api.set({ fetching: true });
    void backup().then(copy => fillIn(api, { copy }));
  }
  const leave = api.me?.thisComputer ? () => undefined : onReturn(api, async me => {
    const [current, copy, config, settings] = await Promise.all([
      version(), canMeasure(me) ? backup() : null, api.state.depth === "pro" ? configuration() : undefined, apiNativeRequest("/api/v1/settings").catch(() => null)
    ]);
    if (!current || !settings || (!copy && api.state.copy) || (config === null && api.state.config))
      return api.toast(stale(api.state.read), { stay: true });
    api.draw({ version: current, copy, config, view: settings, studio: undefined, result: null, message: "", read: Date.now() });
  });
  return () => {
    leave();
    observer.disconnect();
    main.removeEventListener("click", again);
    main.removeEventListener("input", typed);
    main.removeEventListener("change", chose);
    removeEventListener("hashchange", moved);
  };
}

void start({ page: "settings", title: "Settings", place: "", acts, mount, render: view, load });
