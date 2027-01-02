const desk = document.querySelector(".o-desk");
const links = [...document.querySelectorAll(".seg a")];
const panels = [...document.querySelectorAll(".o-paste")];
function choose(id) {
  const current = links.find(a => a.hash === "#" + id);
  if (!current) return;
  for (const a of links) {
    if (a === current) a.setAttribute("aria-current", "true");
    else a.removeAttribute("aria-current");
  }
  desk.dataset.os = id;
  for (const pane of panels) pane.hidden = pane.id !== id;
  document.querySelector("#o-get-say").textContent = "AMC for " + current.textContent + ".";
  document.querySelector(".o-step pre").textContent = document.querySelector(`[data-pc="${id}"] pre`).textContent;
}
for (const a of links) a.addEventListener("click", e => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  history.replaceState(null, "", a.hash);
  choose(a.hash.slice(1));
});
const system = /win/i.test(navigator.platform) ? "win" : /linux/i.test(navigator.platform) ? "linux" : "mac";
choose(panels.find(panel => "#" + panel.id === location.hash)?.id ?? system);
addEventListener("hashchange", () => choose(location.hash.slice(1)));
