// data-theme names the look in use, also when it follows the computer (data-theme-auto). So a style sheet needs one rule for each look.
(() => {
  const { dataset } = document.documentElement;
  const computer = matchMedia("(prefers-color-scheme:light)");
  const use = (choice) => {
    const chosen = choice === "light" || choice === "dark";
    dataset.theme = chosen ? choice : computer.matches ? "light" : "dark";
    if (chosen) delete dataset.themeAuto; else dataset.themeAuto = "";
  };
  let stored = null;
  try { stored = localStorage.getItem("amc-theme"); } catch { /* Storage is optional. */ }
  // Honour earlier choices too.
  use(stored === "clean" ? "light" : stored === "terminal" ? "dark" : stored);
  globalThis.amcUseTheme = use;
})();
