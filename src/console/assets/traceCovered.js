// On the pages about traces that the server draws: while names are covered ("I am showing my screen"), nothing is sent from
// here. api.js does the same for every other page. A form that only searches (method="get") still works.
import { isCovered } from "./look/coverRule.js";

document.addEventListener("submit", (event) => {
  const form = event.target;
  if (form.getAttribute("method") === "get" || !isCovered()) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const note = document.querySelector("main [role=status]");
  if (!note) return;
  note.textContent = "Names are covered now. Uncover them first: open Settings and press the eye in the bar.";
  note.focus();
}, { capture: true });
