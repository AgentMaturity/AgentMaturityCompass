// The page-to-page cross-fade (motion.css @view-transition). A classic script in every page's <head>, so its listeners
// exist before the first frame; module scripts start too late for that. It also sets the colour theme and the folded
// rail before the first paint (shell.js has the switches), so a page never flashes the other theme.
(() => {
  // The page AMC opens with (start.page): a new chat, until the person chooses another one. Only the address without a page name asks for it, so a press on Home is Home.
  const NEW_CHAT = "chat?chat=new", START = { home: "home", "last-chat": "chat", "new-chat": NEW_CHAT, approvals: "approvals" };
  const startPage = () => {
    try {
      const wish = JSON.parse(localStorage.getItem("amc-settings") ?? "{}")["start.page"], left = localStorage.getItem("amc-left") ?? "";
      if (wish === "left") return /^[a-z][\w-]*$/i.test(left) && left !== "login" ? left : "home";
      return Object.hasOwn(START, wish) ? START[wish] : NEW_CHAT;
    } catch { return NEW_CHAT; }
  };
  /** Goes there and answers true, unless this is the page already. */
  globalThis.amcGoToStart = (here) => {
    const page = startPage();
    if (page === here) return false;
    try { sessionStorage.setItem("amc-started", page); } catch { /* no storage: the page says itself what it needs */ }
    location.replace(`./${page}`);
    return true;
  };
  if (location.pathname.endsWith("/console/") && !location.search && !location.hash) globalThis.amcGoToStart("home");
  try {
    const root = document.documentElement;
    if (localStorage.getItem("amc-glass") === "off") root.dataset.solid = "";
    if (localStorage.getItem("amc-motion") === "off") root.dataset.calm = "";
    if (localStorage.getItem("amc-rail") === "collapsed") root.dataset.rail = "collapsed";
    if (localStorage.getItem("amc-depth") === "pro") root.dataset.depth = "pro"; // frame.js keeps it in step on its pages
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
  // "A font of your own" (look.own-letters): the name in quotes, never as style text. Other signs than those of a name do nothing.
  const fontName = (words) => (/^[\p{L}\p{N} .-]{1,60}$/u.test(words ?? "") ? `"${words}"` : "");
  const useLetters = () => {
    const { dataset, style } = document.documentElement, name = fontName(dataset.lookOwnLetters);
    if (name) style.setProperty("--font", `${name}, var(--letters)`); else style.removeProperty("--font");
  };
  useLetters();
  globalThis.amcUseLetters = useLetters;
  globalThis.amcFontName = fontName;
  // A page on paper has the colours of Light. Afterwards the look from before is back.
  let before = null;
  addEventListener("beforeprint", () => {
    const { dataset } = document.documentElement;
    before ??= dataset.themeAuto === undefined ? dataset.theme : "auto";
    dataset.theme = "light";
  });
  addEventListener("afterprint", () => { if (before) useTheme(before); before = null; });
  // "Text size" (look.text-size). base.css makes the whole page larger by --z, and a media rule asks the window, not the
  // room that is left. So the px of the rules about width and height grow with the page. At the usual size nothing changes.
  // "Stronger contrast" (look.contrast): Always lets the rules for more contrast count without the wish of the computer.
  const SIZES = { 90: .9, 110: 1.1, 125: 1.25, 150: 1.5 }, LEAST_ROOM = 320, firstWords = new WeakMap();
  let scale = 1, contrast = false;
  const fitted = (first) => {
    const sized = scale === 1 ? first : first.replace(/((?:min|max)-(?:width|height):\s*)([\d.]+)px/g, (_, name, px) => `${name}${px * scale}px`);
    return contrast ? sized.replace(/\(prefers-contrast:\s*more\)/g, "all") : sized;
  };
  const fitRules = (rules) => {
    for (const rule of rules) {
      // The six rules for large windows set --auto. They ask for the real window.
      if (rule instanceof CSSMediaRule && !rule.cssRules[0]?.style?.getPropertyValue("--auto")) {
        const first = firstWords.get(rule) ?? rule.media.mediaText;
        firstWords.set(rule, first);
        const now = fitted(first);
        if (now !== rule.media.mediaText) rule.media.mediaText = now;
      }
      if (rule.cssRules) fitRules(rule.cssRules);
    }
  };
  const useSize = (newSheet = false) => {
    const root = document.documentElement, style = getComputedStyle(root), step = parseFloat(style.getPropertyValue("--auto"));
    if (!step) return; // a page without look/base.css
    // The standard text size of the browser counts too. A narrow window keeps room for the page, so the text grows less there.
    const want = (SIZES[root.dataset.lookTextSize] ?? 1) * parseFloat(style.fontSize) / 16;
    const text = Math.min(want, Math.max(1, innerWidth / step / LEAST_ROOM)), next = text === 1 ? 1 : step * text;
    if (root.style.getPropertyValue("--text") !== String(text)) root.style.setProperty("--text", String(text));
    const always = root.dataset.lookContrast === "always";
    if (next === scale && always === contrast && !newSheet) return;
    scale = next;
    contrast = always;
    for (const sheet of document.styleSheets) {
      try { fitRules(sheet.cssRules); } catch { /* a sheet that this page may not read keeps its rules */ }
    }
  };
  globalThis.amcUseSize = useSize;
  /** For a script that asks the window itself: is there less room than this many px of the page? */
  globalThis.amcNarrow = (px, side = "width") => matchMedia(`(max-${side}:${px * scale}px)`);
  try { useSize(); } catch { /* no styles yet: the usual size */ }
  addEventListener("resize", () => useSize());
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
