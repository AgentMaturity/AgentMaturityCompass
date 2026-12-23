// The AMC needle: a compass needle that is also the letter A. The mark is still; only the dial moves.
const pol = (r, d, c = 48) => { const a = ((d - 90) * Math.PI) / 180; return `${(c + r * Math.cos(a)).toFixed(2)} ${(c + r * Math.sin(a)).toFixed(2)}`; };
export const arc = (r, a, b, c = 48) => `M${pol(r, a, c)}A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${pol(r, b, c)}`;
const TONE = { auto: ["var(--ink)", "var(--mark-2)"], dark: ["#fff", "#4aef79"], light: ["#0a100c", "#118a3f"], mono: ["currentColor", "currentColor"] };
/** The needle alone. tone "auto" follows the look. */
export function mark(size = 28, tone = "auto", label = "") {
  const c = TONE[tone];
  return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 96 96" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}><path d="M48 8 16 84 48 66Z" fill="${c[0]}"/><path d="M48 8 80 84 48 66Z" fill="${c[1]}"${tone === "mono" ? ' opacity=".55"' : ""}/></svg>`;
}
let icons = 0;
/** The app icon: the needle on black. From 64 px it gets one thin, full, quiet ring. Every icon has its own gradient id, or one loses its ground when another is hidden. */
export const appIcon = (size = 64, ring = size >= 64, id = `ai-${++icons}`) => `<svg class="app-icon" width="${size}" height="${size}" viewBox="0 0 120 120" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2=".5" y2="1"><stop offset="0" stop-color="#1c2521"/><stop offset="1" stop-color="#050706"/></linearGradient></defs><rect x="1" y="1" width="118" height="118" rx="27" fill="url(#${id})" stroke="#ffffff33" stroke-width="1.2"/>${ring ? '<circle cx="60" cy="60" r="46" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="2"/><path d="M60 22 32 94 60 77Z" fill="#fff"/><path d="M60 22 88 94 60 77Z" fill="#4aef79"/>' : '<path d="M60 20 30 96 60 78Z" fill="#fff"/><path d="M60 20 90 96 60 78Z" fill="#4aef79"/>'}</svg>`;
/** The word: the needle is the A in AMC. */
export const word = (h = 22) => `<span class="word" style="--h:${h}px" role="img" aria-label="AMC"><svg width="${(h * 0.94).toFixed(1)}" height="${h}" viewBox="0 0 66 70" aria-hidden="true"><path d="M33 0 0 70 33 57Z" fill="var(--ink)"/><path d="M33 0 66 70 33 57Z" fill="var(--mark-2)"/></svg><b aria-hidden="true">MC</b></span>`;
