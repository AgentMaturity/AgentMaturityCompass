// A chat in a window of its own, so two chats can stand side by side: Cmd or Ctrl and a press on it in the list, the
// middle button of a mouse, or "Open in a new window" in its menu. In the Mac app a link of this kind opens a window
// (scripts/desktop/StudioApp.m), and in a browser a tab. The name of the chat stands in its title (nameTab).
import { rawId } from "./server.js";
import { chatLocation } from "./taskAddress.js";

/** A link, not window.open: the Mac app and every browser follow it the same way, and the new page cannot reach this one. */
export function openBeside(id) {
  const link = Object.assign(document.createElement("a"), { href: `./chat${chatLocation(rawId(id))}`, target: "_blank", rel: "noopener" });
  document.body.append(link);
  link.click();
  link.remove();
}

/** The presses in the list. Without a key a press opens the chat here, as before. */
export function hearBeside(signal) {
  const hear = (event) => {
    const row = event.target.closest?.(".c-open[data-val]");
    if (!row || !(event.type === "auxclick" ? event.button === 1 : event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    event.stopPropagation();
    openBeside(row.dataset.val);
  };
  document.addEventListener("click", hear, { capture: true, signal });
  document.addEventListener("auxclick", hear, { capture: true, signal });
}

export const acts = { beside: (_, __, api) => { api.shut(); openBeside(api.state.open); } };
