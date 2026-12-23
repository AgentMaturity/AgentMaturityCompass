// Keep bookmarked #GUIDE::section routes and the integrity-checked search index.
(() => {
  const content = document.getElementById("doc-content");
  const intro = document.querySelector("#o-start");
  const nav = document.querySelector(".o-list");
  const toggle = intro.querySelector("#o-mode");
  toggle.hidden = false;
  toggle.onclick = () => {
    const files = toggle.getAttribute("aria-pressed") !== "true";
    toggle.setAttribute("aria-pressed", String(files));
    for (const a of intro.querySelectorAll("[data-app]")) a.href = files ? a.dataset.files : a.dataset.app;
    toggle.textContent = files ? "Show the same in the app" : "Show the same in files";
  };
  nav.open = matchMedia("(min-width:1081px)").matches;
  nav.addEventListener("click", event => {
    if (event.target.closest("a") && matchMedia("(max-width:1080px)").matches) nav.open = false;
  });
  document.querySelector(".o-find").hidden = false;
  const input = document.getElementById("search-input");
  const results = document.getElementById("search-results");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", results.id);
  input.setAttribute("aria-expanded", "false");
  results.setAttribute("role", "listbox");
  results.setAttribute("aria-label", "Matching guides");
  let at = -1;
  new MutationObserver(() => {
    const choices = results.querySelectorAll(".search-result[onclick]");
    const open = results.classList.contains("visible") && choices.length > 0;
    input.setAttribute("aria-expanded", String(open));
    input.removeAttribute("aria-activedescendant");
    at = -1;
    choices.forEach((item, index) => {
      item.id = "guide-choice-" + index;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");
    });
  }).observe(results, { childList:true, attributes:true, attributeFilter:["class"] });
  input.addEventListener("keydown", event => {
    const choices = results.querySelectorAll('[role="option"]');
    if (input.getAttribute("aria-expanded") !== "true" || !choices.length) return;
    if (event.key === "Enter" && at >= 0) {
      event.preventDefault();
      choices[at].click();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    if (at >= 0) choices[at].setAttribute("aria-selected", "false");
    at = at < 0 ? (step > 0 ? 0 : choices.length - 1) : (at + step + choices.length) % choices.length;
    choices[at].setAttribute("aria-selected", "true");
    choices[at].scrollIntoView({block:"nearest"});
    input.setAttribute("aria-activedescendant", choices[at].id);
  });
  new MutationObserver(() => {
    const welcome = content.querySelector(":scope > .welcome");
    if (!welcome?.querySelector(".welcome-hero")) return;
    const details = document.createElement("details");
    details.innerHTML = "<summary>More guides and installation details</summary>";
    const old = welcome.querySelector("h1");
    const title = document.createElement("h2");
    title.textContent = old.textContent;
    old.replaceWith(title);
    details.append(welcome);
    content.replaceChildren(intro, details);
  }).observe(content,{childList:true});
  // The existing viewer uses clickable headings. Give them keyboard equivalents.
  document.addEventListener("DOMContentLoaded", () => {
    for (const heading of nav.querySelectorAll("h4")) {
      heading.tabIndex = 0;
      heading.setAttribute("role","button");
      const state = () => heading.setAttribute("aria-expanded",String(heading.classList.contains("expanded")));
      state();
      heading.addEventListener("click",state);
      heading.onkeydown = e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); heading.click(); }
      };
    }
  });
})();
