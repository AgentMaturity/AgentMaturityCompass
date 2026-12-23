(() => {

const root = document.documentElement;
const picker = document.querySelector("#o-theme");
const system = matchMedia("(prefers-color-scheme:light)");
const menu = document.querySelector(".o-fold");
const foot = document.querySelector(".o-giant canvas");
let light;

function appearance() {
  const choice = root.dataset.theme ?? "auto";
  picker.value = choice;
  document.body.classList.toggle("clean-theme", choice === "light" || (choice === "auto" && system.matches));
  document.dispatchEvent(new Event("amc-appearance"));
  light?.redraw();
}
picker.hidden = false;
picker.addEventListener("change", () => {
  if (picker.value === "auto") delete root.dataset.theme;
  else root.dataset.theme = picker.value;
  appearance();
  try { localStorage.setItem("amc-theme", picker.value); } catch { /* Keep this page usable. */ }
});
system.addEventListener("change", appearance);
appearance();
document.addEventListener("keydown", e => {
  if (menu.open && e.key === "Escape") {
    menu.open = false;
    menu.querySelector("summary").focus();
  }
});
document.addEventListener("click", e => {
  if (!menu.contains(e.target) || e.target.closest("a")) menu.open = false;
});
document.addEventListener("focusin", e => {
  if (!menu.contains(e.target)) menu.open = false;
});
const scroll = () => root.classList.toggle("scrolled", scrollY > 8);
scroll();
addEventListener("scroll", scroll, { passive: true });
if (location.protocol !== "file:") import("./light.js").then(({lightUp,drawLand}) => {
if (document.querySelector(".world>.field")) requestAnimationFrame(() => { light = lightUp(document.body); });
if (foot) new IntersectionObserver(([entry], observer) => {
  if (!entry.isIntersecting) return;
  observer.disconnect();
  new ResizeObserver(() => drawLand(foot)).observe(foot);
}).observe(foot);

});
for (const button of document.querySelectorAll("[data-copy]")) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    const parent = button.parentElement;
    const line = parent.querySelector("code").textContent;
    const message = parent.querySelector('[role="status"]');
    try {
      await navigator.clipboard.writeText(line);
      message.textContent = "Copied.";
      button.textContent = "Copy it again";
    } catch {
      message.textContent = "Select the line above and copy it.";
    }
  });
}
})();
