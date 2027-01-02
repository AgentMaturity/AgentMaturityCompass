import { html } from "../html.js";
import { btn } from "../kit.js";

/** @returns {import("../html.js").Html} The 32 marks of the prototype, in four quarters. */
export function dial(done, size = 640) {
  return html`<svg class="dial" width="${size}" height="${size}" viewBox="14 14 372 372" aria-hidden="true">
    <circle cx="200" cy="200" r="181" fill="var(--sunk)" fill-opacity=".54" stroke="var(--line-2)" stroke-width="3"/>
    ${Array.from({ length: 32 }, (_, i) => {
      const angle = Math.floor(i / 8) * 90 + 8 + (i % 8) * 74 / 7;
      return html`<path class="tk ${i < done ? "done" : "todo"}" transform="rotate(${angle} 200 200)"
        d="${i % 8 ? "M200 50V32" : "M200 56V30"}"/>`;
    })}
    ${size === 340 && html`<path d="M200 70 168 256 200 232Z" fill="var(--lume-hi)"/>
      <path d="M200 70 232 256 200 232Z" fill="var(--mark-2)"/>`}</svg>`;
}

/** @returns {void} Pages other than login need the sheet only when a link opens or AMC stops. */
export function startSheet(doc) {
  const href = "./assets/look/parts/start.css";
  if (doc.querySelector('link[href="' + href + '"]')) return;
  const sheet = doc.createElement("link");
  sheet.rel = "stylesheet";
  sheet.href = href;
  sheet.onload = () => globalThis.amcUseSize?.(true); // its rules follow the text size too
  doc.head.append(sheet);
}

/** @returns {{ title: string, line: string }} */
export function startWords(kind, mac) {
  const again = mac ? "Open the app again." : "Type amc up.";
  if (kind === "linkDone") return { title: "This link has done its work.", line: again };
  if (kind === "offline") return { title: "AMC is not running.", line: again };
  if (kind === "limited") return { title: "Too many attempts.", line: "Wait a minute before trying again." };
  if (kind === "requestFailed") return { title: "AMC could not open this link.", line: again };
  return { title: "Starting AMC", line: "Checking AMC on this computer" };
}

/** What a link leads to, said before the sign-in, or null. It says the kind only: AMC does not know yet who asks.
 *  @returns {{ title: string, line: string } | null} */
export function waitsBehind(next) {
  const [page, query] = String(next ?? "").split("?"), id = (name) => new URLSearchParams(query).get(name);
  if (page === "chat" && id("chat") && id("chat") !== "new") return { title: "Sign in to open this chat.", line: "It opens for the person who began it." };
  return page === "approvals" && id("approval") ? { title: "Sign in to see this question.", line: "It opens for the people who may answer it." } : null;
}

/** @returns {import("../html.js").Html} */
export function startView(kind, mac) {
  const { title, line } = startWords(kind, mac);
  return html`<div class="w-start"><div class="w-sun" data-lamp="1.5">${dial(0, 340)}</div>
    <h1 tabindex="-1">${title}</h1><p class="w-line" role="status">${line}</p>
    ${kind !== "loading" && btn(kind === "offline" ? "Retry" : "Sign in", { go: true, to: "./login" })}</div>`;
}
