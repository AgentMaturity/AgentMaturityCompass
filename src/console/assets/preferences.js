import { apiGet } from "./api.js";
import { themeChoice } from "./shell.js";
import { readApi } from "./hpKit.js";
import { start } from "./look/frame.js";
import { onReturn, stale } from "./self/reads.js";
import { canMeasure } from "./preferences/facts.js";
import { acts, view } from "./preferences/view.js";

const root = document.documentElement;
const choices = () => ({ theme: themeChoice(root.dataset), depth: root.dataset.depth,
  glass: root.hasAttribute("data-solid") ? "off" : "on", motion: root.hasAttribute("data-calm") ? "off" : "on" });

const version = () => apiGet("/api/v1/health").then(v => v.version, () => "");
const configuration = () => readApi("/api/v1/config/status").catch(() => null);
const backup = () => apiGet("/ops/backup/status").catch(() => null);

function mount(_, api) {
  if (api.state.signedOut) return;
  const update = () => {
    api.set(choices());
    if (!api.me?.thisComputer && api.state.depth === "pro" && api.state.config === undefined) {
      api.set({ config: "loading" });
      void configuration().then(config => api.draw({ config }));
    }
  };
  const observer = new MutationObserver(update);
  observer.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-theme-auto", "data-depth"] });
  update();
  // Without an account there is only the look of this browser. The server keeps the rest for people with a name.
  if (api.me?.thisComputer) return () => observer.disconnect();
  if (canMeasure(api.me) && !api.state.fetching && api.state.copy === undefined) {
    api.set({ fetching: true });
    void backup().then(copy => api.draw({ copy }));
  }
  const leave = onReturn(api, async me => {
    const [current, copy, config] = await Promise.all([
      version(), canMeasure(me) ? backup() : null, api.state.depth === "pro" ? configuration() : undefined
    ]);
    if (!current || (!copy && api.state.copy) || (config === null && api.state.config))
      return api.toast(stale(api.state.at), { stay: true });
    api.draw({ version: current, copy, config, studio: undefined, result: null, message: "", at: Date.now() });
  });
  return () => {
    leave();
    observer.disconnect();
  };
}

void start({ page: "settings", title: "Preferences", place: "", acts, mount, render: view,
  load: async ({ me }) => ({ me, origin: location.origin, ...choices(), at: Date.now(), version: me.thisComputer ? "" : await version() }) });
