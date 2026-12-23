// Icons that only the pages of Evidence use. Same grid and same line as icons.js.
import { html } from "../html.js";

const SIGNS = {
  open: "m9 5.5 6.5 6.5L9 18.5",
  back: "M20 12H4.5M11 5.5 4.5 12l6.5 6.5",
  file: "M6.6 3.6h6.8l5 5v10.8a1.6 1.6 0 0 1-1.6 1.6H6.6A1.6 1.6 0 0 1 5 19.4V5.2a1.6 1.6 0 0 1 1.6-1.6ZM8.6 13h6.8M8.6 16.6h4.4",
  link: "M10 13.6a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5l-1 1M14 10.4a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 19l1-1"
};

/** A drawing beside words. It is hidden from screen readers. */
export const sign = (name, size = 20) => html`<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${SIGNS[name]}"/></svg>`;
