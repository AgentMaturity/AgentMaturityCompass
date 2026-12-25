// The drawings that only these pages need, in the form of look/icons.js: [the thing, what it is about].
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";

const PICS = {
  back: ["M19.5 12H5", "m11 6-6 6 6 6"],
  environment: ["M5 19c0-8.4 5-13.4 14.4-14-.2 9.4-5 14.4-12 13.2", "M5 20.4c1.6-5 4.4-8.2 8.4-10.2"],
  health: ["M12 20C6.4 16 3.6 12.8 3.6 9.2A4.4 4.4 0 0 1 12 7a4.4 4.4 0 0 1 8.4 2.2c0 3.6-2.8 6.8-8.4 10.8Z", "M7.6 12h2.6l1.4-2.6 1.8 4.6 1-2h2"],
  wealth: ["M12 20.6a8.6 8.6 0 1 0 0-17.2 8.6 8.6 0 0 0 0 17.2Z",
    "M14.8 9.2c-.6-1-1.6-1.4-2.8-1.4-1.6 0-2.8.8-2.8 2.1 0 3 5.6 1.3 5.6 4.2 0 1.3-1.2 2.1-2.8 2.1-1.3 0-2.4-.5-3-1.5M12 6.2v11.6"],
  education: ["M2.8 9.4 12 5l9.2 4.4L12 13.8Z", "M6.8 11.6v4.8c3 2.3 7.4 2.3 10.4 0v-4.8"],
  mobility: ["M6 20a2.4 2.4 0 1 0 0-4.8A2.4 2.4 0 0 0 6 20ZM18 8.8A2.4 2.4 0 1 0 18 4a2.4 2.4 0 0 0 0 4.8Z", "M8.4 17.6h6a3.4 3.4 0 0 0 0-6.8H9.8a3.2 3.2 0 0 1 0-6.4h5.8"],
  technology: ["M7 7h10v10H7ZM10 3.6V7M14 3.6V7M10 17v3.4M14 17v3.4M3.6 10H7M3.6 14H7M17 10h3.4M17 14h3.4", "M10.4 10.4h3.2v3.2h-3.2Z"],
  governance: ["M4 20h16M4.6 9.6h14.8L12 4Z", "M7.2 12.4v5M12 12.4v5M16.8 12.4v5"],
  key: ["M15 13.8a5 5 0 1 0-4.8-3.6L4 16.4V20h3.6v-2.2h2.2v-2.2l2-2a5 5 0 0 0 3.2.2Z", "M16 8.2h.01"],
  server: ["M4.4 4.8h15.2v6H4.4ZM4.4 13.2h15.2v6H4.4Z", "M8 7.8h.01M8 16.2h.01"],
  file: ["M6.6 3.6h6.8l5 5v10.8a1.6 1.6 0 0 1-1.6 1.6H6.6A1.6 1.6 0 0 1 5 19.4V5.2a1.6 1.6 0 0 1 1.6-1.6Z", "M8.6 13h6.8M8.6 16.6h4.4"],
  folder: ["M3.6 18.2V6.4A1.6 1.6 0 0 1 5.2 4.8h4l2.1 2.6h7.5A1.6 1.6 0 0 1 20.4 9v9.2a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6Z", "M3.6 11h16.8"],
  eye: ["M2.8 12S6.2 5.8 12 5.8 21.2 12 21.2 12 17.8 18.2 12 18.2 2.8 12 2.8 12Z", "M12 14.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z"],
  later: ["M12 20.6a8.6 8.6 0 1 0 0-17.2 8.6 8.6 0 0 0 0 17.2Z", "M12 7.4V12l3 2"]
};

export function pic(name, size = 22) {
  if (!Object.hasOwn(PICS, name)) return ico(name, size);
  const [thing, about] = PICS[name];
  return html`<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"
    stroke-linejoin="round" aria-hidden="true"><path d="${thing}"/><path d="${about}"/></svg>`;
}
