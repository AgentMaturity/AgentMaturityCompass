const paper = document.querySelector(".o-source");
const buttons = document.querySelectorAll(".o-places button");
function show(active) {
  paper.dataset.on = active.dataset.val;
  for (const code of paper.querySelectorAll("code")) code.classList.toggle("on", code.dataset.line === active.dataset.line);
  for (const button of buttons) button.setAttribute("aria-pressed", String(button === active));
}
for (const button of buttons) {
  button.disabled = false;
  button.addEventListener("click", () => show(button));
}
show(buttons[0]);
