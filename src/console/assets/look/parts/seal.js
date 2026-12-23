// The seal: the picture for "this was signed, and nothing changed". Whole, broken, grey (nothing is known yet), or
// striped for made-up data. The page decides which one is true. This part never says more than it was asked to say.
import { html } from "../html.js";

const round = (value) => value.toFixed(2);
/** The edge of the seal: a circle with 64 small waves. */
const EDGE = `M${Array.from({ length: 384 }, (_, at) => {
  const turn = (at * 2 * Math.PI) / 384;
  const radius = 95 + 1.7 * Math.cos(turn * 64);
  return `${round(100 + radius * Math.sin(turn))} ${round(100 - radius * Math.cos(turn))}`;
}).join("L")}Z`;
const CRACK = "M112 -4 96 38 110 64 90 98 106 128 94 160 104 204";

let count = 0;

/**
 * @param {{ size?: number, state?: "whole" | "broken" | "grey", made?: boolean, words?: string, label: string }} options
 *   words run around the edge (only on a seal of 180 px or more). label is what a screen reader says.
 */
export function seal({ size = 216, state = "whole", made = false, words = "", label }) {
  const id = `seal-${++count}`;
  const stops = (list) => list.map(([at, name]) => html`<stop offset="${at}" stop-color="var(--seal-${name})"/>`);
  const written = words && size >= 180;
  const body = html`<path d="${EDGE}" fill="url(#${id}${made ? "h" : "a"})"/>
    ${made && html`<circle cx="100" cy="100" r="86" fill="var(--seal-band)"/>`}
    <circle cx="100" cy="100" r="66" fill="url(#${id}b)" stroke="var(--seal-rim)" stroke-width=".9"/>
    <path d="M100 56 71 134 100 115.7Z" fill="var(--seal-n1)"/><path d="M100 56 129 134 100 115.7Z" fill="var(--seal-n2)"/>
    ${written ? html`<text class="seal-words"><textPath href="#${id}t" textLength="462">${words}</textPath></text>`
    : html`<circle class="seal-dots" cx="100" cy="100" r="77"/>`}`;
  return html`<svg class="seal ${state}${made ? " made" : ""}" width="${size}" height="${size}" viewBox="-6 -6 212 212" role="img" aria-label="${label}">
    <defs><linearGradient id="${id}a" x1=".1" y1="0" x2=".8" y2="1">${stops([[0, 1], [.42, 2], [1, 3]])}</linearGradient>
      <linearGradient id="${id}b" x1=".2" y1="0" x2=".7" y2="1">${stops([[0, 4], [1, 5]])}</linearGradient>
      <pattern id="${id}h" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7"
        fill="var(--seal-band)"/><rect width="2.6" height="7" fill="var(--seal-2)"/></pattern>
      <path id="${id}t" d="M100 24.5a75.5 75.5 0 1 1-.01 0"/>
      ${state === "broken" && html`<clipPath id="${id}left"><path d="${CRACK}H-40V-20Z"/></clipPath><clipPath id="${id}right"><path d="${CRACK}H240V-20Z"/></clipPath>`}</defs>
    ${state === "broken" ? ["left", "right"].map((side) => html`<g class="${side}"><g clip-path="url(#${id}${side})">${body}</g></g>`) : body}</svg>`;
}
