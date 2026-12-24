// The page-to-page cross-fade (motion.css @view-transition). A classic script in every page's <head>, so its listeners
// exist before the first frame; module scripts start too late for that. It also sets the colour theme and the folded
// rail before the first paint (shell.js has the switches), so a page never flashes the other theme.
(() => {
  try {
    const root = document.documentElement;
    if (localStorage.getItem("amc-glass") === "off") root.dataset.solid = "";
    if (localStorage.getItem("amc-motion") === "off") root.dataset.calm = "";
    if (localStorage.getItem("amc-rail") === "collapsed") root.dataset.rail = "collapsed";
    // The other choices of the look (choices.js): look.text becomes data-look-text.
    for (const [id, value] of Object.entries(JSON.parse(localStorage.getItem("amc-settings") ?? "{}"))) {
      if (id.startsWith("look.")) root.setAttribute(`data-${id.replaceAll(".", "-")}`, String(value));
    }
  } catch { /* no storage, or no document yet: the open rail */ }
  // The window's title bar takes the page colour of the theme in use (manifest.json can name only one colour).
  const themeBar = () => {
    try {
      for (const old of document.querySelectorAll('meta[name="theme-color"]')) old.remove();
      const color = getComputedStyle(document.documentElement).getPropertyValue(`--compass-${document.documentElement.dataset.theme}-bg`).trim();
      if (!color) return;
      const meta = document.createElement("meta");
      meta.name = "theme-color";
      meta.content = color;
      document.head.append(meta);
    } catch { /* no head yet: the manifest's colour */ }
  };
  // data-theme names the theme in use, also when it follows the computer (data-theme-auto). So one rule for each theme is
  // enough in a style sheet. Without JavaScript the sheets of the page follow the computer by themselves.
  const computer = matchMedia("(prefers-color-scheme: light)");
  const useTheme = (choice) => {
    const { dataset } = document.documentElement, chosen = choice === "light" || choice === "dark";
    dataset.theme = chosen ? choice : computer.matches ? "light" : "dark";
    if (chosen) delete dataset.themeAuto; else dataset.themeAuto = "";
    themeBar();
  };
  let kept = null;
  try { kept = localStorage.getItem("amc-theme"); } catch { /* no storage: the theme of the computer */ }
  useTheme(kept);
  globalThis.amcUseTheme = useTheme;
  computer.addEventListener("change", () => { if (document.documentElement.dataset.themeAuto !== undefined) useTheme("auto"); });
  const quiet = () => document.documentElement?.dataset?.calm !== undefined || document.visibilityState === "hidden" || matchMedia("(prefers-reduced-motion: reduce)").matches;
  // A transition that is skipped rejects ready, finished and updateCallbackDone; a hidden page or reduced motion skips it.
  const settle = (transition) => {
    if (!transition) return;
    for (const key of ["ready", "finished", "updateCallbackDone"]) transition[key]?.catch(() => {});
    if (quiet()) transition.skipTransition();
  };
  addEventListener("pageswap", (event) => settle(event.viewTransition));
  addEventListener("pagereveal", (event) => settle(event.viewTransition));
  // Chromium drops an arriving fade before pagereveal when the page's module scripts are still loading at its first
  // frame (most console pages): the page never receives the transition, only its rejected promise, which lands here.
  addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    if (reason instanceof DOMException && reason.name === "AbortError" && /transition was skipped/i.test(reason.message)) event.preventDefault();
  });
})();
