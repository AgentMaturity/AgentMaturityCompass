// Tells AMC that somebody is there, for "Lock after" in the settings (docs/SETTINGS.md): at most once a minute, and only
// after somebody typed, pressed or moved the mouse. What a page reads by itself does not count. AMC decides about the lock.
const MINUTE = 60_000;
let watching = false;

/** `tell` says that somebody is there, `look` asks whether AMC is locked now, `minutes` gives the choice, or undefined for never. */
export function watchHere({ tell, look, minutes }) {
  if (watching) return;
  watching = true;
  let last = Date.now(), told = 0, waiting;
  const send = () => { waiting = undefined; told = Date.now(); tell(); };
  const seen = () => {
    last = Date.now();
    waiting ??= setTimeout(send, Math.max(0, told + MINUTE - last));
  };
  for (const type of ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"]) addEventListener(type, seen, { passive: true, capture: true });
  const check = () => { const after = Number(minutes()); if (after > 0 && Date.now() - last >= after * MINUTE) look(); };
  setInterval(check, MINUTE / 2);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
}
