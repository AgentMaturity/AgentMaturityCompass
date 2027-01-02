// The drawings of the new look: icons and the word AMC. No picture files, and every icon takes the colour of the words
// beside it. Colour means something only on a state.
import { html } from "./html.js";

/**
 * Icons on a grid of 24, one line of 1.8. Two parts each: the thing, and what it is about. "f:" fills the second part.
 * Add an icon when a page needs it, so this list never holds one that nobody sees.
 */
const ICONS = {
  // the six places and All tools
  home: ["M4 10.8 12 4l8 6.8V19a1.6 1.6 0 0 1-1.6 1.6H5.6A1.6 1.6 0 0 1 4 19Z", "M12 20.4v-5.4"],
  chat: ["M4 5.4h16v11h-8.4L7 20v-3.6H4Z", "M8.4 11h.01M12 11h.01M15.6 11h.01"],
  agents: ["M12 20.8a8.8 8.8 0 1 0 0-17.6 8.8 8.8 0 0 0 0 17.6Z", "f:M12 6 8.6 16.6 12 14.6 15.4 16.6Z"],
  approvals: ["M9.6 11a3.6 3.6 0 1 0 0-7.2 3.6 3.6 0 0 0 0 7.2ZM3.4 20.2c.4-3.7 2.9-5.8 6.2-5.8 1 0 2 .2 2.8.6",
    "m14.4 18 2.3 2.3 4.2-4.7"],
  evidence: ["M3.6 18.4V6.6A1.6 1.6 0 0 1 5.2 5h4l2.1 2.5h7.5a1.6 1.6 0 0 1 1.6 1.6v9.3a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6Z",
    "f:M12 16.6a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6Z"],
  connections: ["M7 9.8a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM17 20.2a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z", "M7 9.8v3.4a4 4 0 0 0 4 4h3"],
  toolbox: ["M4 4h6.4v6.4H4ZM13.6 4H20v6.4h-6.4ZM4 13.6h6.4V20H4Z", "M13.6 13.6H20V20h-6.4Z"],
  // what a press does
  plus: ["", "M12 5v14M5 12h14"],
  search: ["M10.8 17.4a6.6 6.6 0 1 0 0-13.2 6.6 6.6 0 0 0 0 13.2Z", "m15.7 15.7 4.5 4.5"],
  send: ["M12 19.5V5", "m6 11 6-6 6 6"],
  check: ["", "m5 12.6 4.6 4.6L19 7.4"],
  close: ["", "M6 6l12 12M18 6 6 18"],
  copy: ["M8.5 8.5h11v11h-11Z", "M15.5 8.5v-4h-11v11h4"],
  more: ["", "f:M5 13.7a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4ZM12 13.7a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4Z"
    + "M19 13.7a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4Z"],
  down: ["", "m6 9 6 6 6-6"],
  open: ["", "m9 6 6 6-6 6"],
  back: ["M19.5 12H5", "m11 6-6 6 6 6"],
  edit: ["M4 20h4.2L19 9.2 14.8 5 4 15.8Z", "m12.6 7.2 4.2 4.2"],
  save: ["M5 14v5.4h14V14", "M12 4v11M8 11.4l4 4 4-4"],
  retry: ["M19.6 12a7.6 7.6 0 1 1-2.3-5.4", "M20 3.6v4.6h-4.6"],
  pin: ["M9 4h6l-.8 6.2 3.2 3.4H6.6l3.2-3.4Z", "M12 13.6V20"],
  // things
  person: ["M12 11.4a3.9 3.9 0 1 0 0-7.8 3.9 3.9 0 0 0 0 7.8Z", "M4.6 20.4c.6-3.9 3.6-5.9 7.4-5.9s6.8 2 7.4 5.9"],
  people: ["M9 11.2a3.6 3.6 0 1 0 0-7.2 3.6 3.6 0 0 0 0 7.2ZM2.6 19.8c.5-3.6 3.1-5.4 6.4-5.4s5.9 1.8 6.4 5.4",
    "M15.6 4.4a3.6 3.6 0 0 1 0 6.6M17.6 14.8c2 .7 3.4 2.3 3.8 5"],
  sliders: ["M5 4v7M5 15.4V20M12 4v3M12 11.4V20M19 4v9M19 17.4V20", "M3 13.2h4M10 9.2h4M17 15.2h4"],
  lock: ["M5.6 10.6h12.8v9.6H5.6Z", "M8.4 10.6V7.4a3.6 3.6 0 0 1 7.2 0v3.2"],
  list: ["M8.6 6.5H20M8.6 12H20M8.6 17.5H20", "M4.4 6.5h.01M4.4 12h.01M4.4 17.5h.01"],
  memory: ["M6 4.4h12v15.8l-6-4-6 4Z", "M9.4 8.8h5.2"],
  key: ["M15 13.8a5 5 0 1 0-4.8-3.6L4 16.4V20h3.6v-2.2h2.2v-2.2l2-2a5 5 0 0 0 3.2.2Z",
    "f:M16 9.6a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8Z"],
  globe: ["M12 20.6a8.6 8.6 0 1 0 0-17.2 8.6 8.6 0 0 0 0 17.2ZM3.4 12h17.2",
    "M12 3.4c2.4 2.4 3.4 5.4 3.4 8.6s-1 6.2-3.4 8.6c-2.4-2.4-3.4-5.4-3.4-8.6s1-6.2 3.4-8.6Z"],
  computer: ["M5 16V6.8a1.6 1.6 0 0 1 1.6-1.6h10.8A1.6 1.6 0 0 1 19 6.8V16", "M2.8 18.8h18.4"],
  cloud: ["M7.4 18.4a4.4 4.4 0 0 1-.5-8.8 5.6 5.6 0 0 1 10.8 1.2 3.8 3.8 0 0 1-.5 7.6Z", "M12 11.4v4M10 13.4h4"],
  eye: ["M2.8 12S6.2 5.8 12 5.8 21.2 12 21.2 12 17.8 18.2 12 18.2 2.8 12 2.8 12Z",
    "f:M12 14.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z"],
  file: ["M6.6 3.6h6.8l5 5v10.8a1.6 1.6 0 0 1-1.6 1.6H6.6A1.6 1.6 0 0 1 5 19.4V5.2a1.6 1.6 0 0 1 1.6-1.6Z",
    "M8.6 13h6.8M8.6 16.6h4.4"],
  picture: ["M3.8 5h16.4v14H3.8Z", "m4.4 17 5-5.4 3.6 3.8 2.4-2.4 4.4 4M15.4 9.4h.01"],
  folder: ["M3.6 18.2V6.4A1.6 1.6 0 0 1 5.2 4.8h4l2.1 2.6h7.5A1.6 1.6 0 0 1 20.4 9v9.2a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6Z",
    "M3.6 11h16.8"],
  book: ["M4.4 5.4c2.6-.8 5.2-.6 7.6 1 2.4-1.6 5-1.8 7.6-1v13c-2.6-.8-5.2-.6-7.6 1-2.4-1.6-5-1.8-7.6-1Z", "M12 6.4v13"],
  // the products of AMC
  gauge: ["M5 18.6a8.8 8.8 0 1 1 14 0", "M12 14.4 15.6 9M12 14.4h.01"],
  shield: ["M12 3.4 19 6v5.6c0 4.3-2.9 7.4-7 9-4.1-1.6-7-4.7-7-9V6Z", "m9 11.9 2.2 2.2 3.9-4.2"],
  scales: ["M5.2 7 2.8 13.2a2.5 2.5 0 0 0 4.8 0ZM18.8 7l-2.4 6.2a2.5 2.5 0 0 0 4.8 0Z", "M12 4v16M8.4 20.2h7.2M5.2 6.8h13.6"],
  passport: ["M6 3.6h12v16.8H6Z", "M12 12.8a2.9 2.9 0 1 0 0-5.8 2.9 2.9 0 0 0 0 5.8ZM9.4 16.8h5.2"],
  build: ["m12 3.4 7.6 4.3v8.6L12 20.6l-7.6-4.3V7.7Z", "m4.4 7.7 7.6 4.3 7.6-4.3M12 12v8.6"],
  // states
  alert: ["M12 4 21 19.4H3Z", "M12 10v4M12 16.8h.01"],
  stopped: ["M8.4 3.8h7.2l4.6 4.6v7.2l-4.6 4.6H8.4l-4.6-4.6V8.4Z", "M8.4 12h7.2"],
  unknown: ["M12 20.6a8.6 8.6 0 1 0 0-17.2 8.6 8.6 0 0 0 0 17.2Z",
    "M9.6 9.6a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2.9-1.2 1.8M12 16.6h.01"]
};

/** An icon beside words. It is hidden from screen readers, so a button with an icon alone needs its own aria-label. */
export function ico(name, size = 22) {
  const [thing, about] = Object.hasOwn(ICONS, name) ? ICONS[name] : ICONS.unknown;
  const second = about.startsWith("f:")
    ? html`<path d="${about.slice(2)}" fill="currentColor" stroke="none"/>`
    : html`<path d="${about}"/>`;
  return html`<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${
    thing && html`<path d="${thing}"/>`}${second}</svg>`;
}

const NEEDLE = html`<path d="M33 0 0 70 33 57Z" fill="var(--ink)"/><path d="M33 0 66 70 33 57Z" fill="var(--brand)"/>`;

/** The needle of the compass alone. It turns while an AI writes. */
export const needle = (height = 22) => html`<svg width="${(height * 0.94).toFixed(1)}" height="${height}" viewBox="0 0 66 70"
  aria-hidden="true">${NEEDLE}</svg>`;

/** The word AMC. Its A is the needle of a compass. */
export const word = (height = 22) => html`<span class="word" style="--h:${height}px" role="img" aria-label="AMC">${
  needle(height)}<b aria-hidden="true">MC</b></span>`;
