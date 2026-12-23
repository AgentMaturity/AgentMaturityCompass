// CSS follows the system until a person chooses a look. Honour earlier choices too.
(() => {
  try {
    const stored = localStorage.getItem("amc-theme");
    const value = stored === "clean" ? "light" : stored === "terminal" ? "dark" : stored;
    if (value === "light" || value === "dark") document.documentElement.dataset.theme = value;
  } catch { /* Storage is optional. */ }
})();
