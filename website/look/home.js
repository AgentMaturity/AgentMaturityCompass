(() => {
const road = document.querySelector(".o-road");
const choices = road.querySelectorAll(".o-picks button");
const say = road.querySelector(".o-out");
const gate = road.querySelector(".o-say button");
function select(lane) {
  road.dataset.on = lane;
  for (const button of choices) {
    const picked = button.dataset.val === (lane === "yes" ? "ask" : lane);
    button.setAttribute("aria-pressed", String(picked));
    if (picked) say.textContent = lane === "yes" ? gate.dataset.result : button.dataset.result;
  }
  gate.hidden = lane !== "ask" && lane !== "yes";
  gate.textContent = lane === "yes" ? "Close the gate again" : "Say yes";
}
for (const button of choices) {
  button.disabled = false;
  button.addEventListener("click", () => select(button.dataset.val));
}
gate.hidden = false;
gate.addEventListener("click", () => select(road.dataset.on === "ask" ? "yes" : "ask"));

const box = document.querySelector(".o-record textarea");
const art = document.querySelector(".o-record .seal");
const words = document.querySelector(".o-sealed");
const undo = document.querySelector(".o-undo");
let revision = 0;
function unavailable() {
  words.textContent = "The check could not run. Use a browser with Ed25519 support over HTTPS.";
  art.hidden = true;
  box.readOnly = true;
}
async function enableSeal() {
  try {
    const { intact, name } = await import("./seal.js");
    if (!await intact(name)) return unavailable();
    const check = async () => {
      const turn = ++revision;
      const value = box.value;
      words.textContent = "Checking…";
      undo.hidden = value === name;
      try {
        const whole = await intact(value);
        if (revision !== turn) return;
        art.classList.toggle("broken", !whole);
        const message = whole ? "The seal is whole. The signature matches." : "The seal broke. The signature does not match.";
        art.setAttribute("aria-label", message);
        words.textContent = message;
      } catch { if (revision === turn) unavailable(); }
    };
    box.readOnly = false;
    box.addEventListener("input", check);
    undo.addEventListener("click", () => { box.value = name; box.focus(); check(); });
    await check();
  } catch { unavailable(); }
}
if (location.protocol !== "file:") enableSeal();
else unavailable();

// Load the existing industry example only as it approaches the reader.
const demo = document.getElementById("check-example");
async function examples() {
  for (const name of ["starter-data", "starter-search", "starter-demo"]) {
    const loaded = await new Promise(resolve => {
      const script = document.createElement("script");
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      script.src = name + ".js";
      document.head.append(script);
    });
    if (!loaded) break;
  }
}
if (location.hash === "#check-example" || location.search || !("IntersectionObserver" in window)) examples();
else if (location.protocol === "file:") examples();
else new IntersectionObserver(([entry], observer) => {
  if (entry.isIntersecting) { observer.disconnect(); examples(); }
}, {rootMargin:"500px"}).observe(demo);

function followBookmark() {
  const target = document.getElementById(location.hash.slice(1));
  if (!target) return;
  if (target.id === "install" || target.id === "desktop") {
    location.replace("get.html" + (target.id === "desktop" ? "#mac" : ""));
    return;
  }
  const details = target.closest("details");
  if (details) { details.open = true; target.scrollIntoView(); }
}
// The older product drawer intercepts anchors after the first time it opens.
for (const link of document.querySelectorAll('a[href="#domains"]')) link.addEventListener("click", () => {
  document.getElementById("domains").open = true;
});
const more = document.getElementById("paths");
more.addEventListener("toggle", () => {
  if (!more.open || more.dataset.loaded) return;
  more.dataset.loaded = "true";
  document.querySelector(".product-tabs").hidden = false;
  const sheet = document.createElement("link");
  sheet.rel = "stylesheet";
  sheet.href = "anatomy.css";
  document.head.append(sheet);
  for (const src of ["script.js", "anatomy.js"]) {
    const script = document.createElement("script");
    script.src = src;
    document.body.append(script);
  }
});
followBookmark();
addEventListener("hashchange", followBookmark);
})();
