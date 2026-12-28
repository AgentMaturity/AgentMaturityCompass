// Two windows of one browser show the same chats. The window that changed a chat says so to the others, and they read their
// chats again. AMC looks then who may see them. No word, name or number of a chat goes from window to window.
import { withBase } from "../api.js";

const TOGETHER = 200; // milliseconds: a message and the marks that come with it are read once
const others = typeof BroadcastChannel === "undefined" || typeof document === "undefined" ? null : new BroadcastChannel(`amc-chats ${withBase("/")}`);

/** This window changed a chat. */
export const tellWindows = () => others?.postMessage("changed");

/** `read`: reads the chats again. The own window does not hear itself. `kept`: where the browser keeps the marks of a person
 *  without an account (marks.js). The browser tells the other windows of a change there by itself. */
export function hearWindows(read, signal, kept) {
  let soon;
  const hear = () => { clearTimeout(soon); soon = setTimeout(() => { read(); }, TOGETHER); };
  others?.addEventListener("message", hear, { signal });
  addEventListener("storage", ({ key }) => { if (key === kept) hear(); }, { signal });
  signal.addEventListener("abort", () => clearTimeout(soon));
}
