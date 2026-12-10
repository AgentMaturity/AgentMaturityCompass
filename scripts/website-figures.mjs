#!/usr/bin/env node
/**
 * Builds the home page's isometric figures into website/figures/<name>.json ({ name, html }). The page loads each one when the
 * reader scrolls near it (website/anatomy.js), so the page itself stays small.
 *
 *   node scripts/website-figures.mjs            write the figures
 *   node scripts/website-figures.mjs --check    exit 1 when a figure file is stale
 *   node scripts/website-figures.mjs --preview <dir>   also write one standalone page per figure
 *
 * The drawing kit is scripts/vendor/anatomy/iso-kit.mjs (MIT, github.com/wheresryan22/anatomy). It runs here only;
 * the page gets plain SVG. The projection is affine, so each figure carries the screen vector of one world unit on
 * each axis (`data-model`), and website/anatomy.js moves the parts with those.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as k from "./vendor/anatomy/iso-kit.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const round = (value) => Math.round(value * 100) / 100;
const vec = (P, by) => k.axisVector(P, by).map(round);

/** Shorthand bound to one projection. */
function tools(P) {
  const at = (point) => k.iso(point, P);
  return {
    at,
    S: (paths, style) => k.solidSvg(paths, style),
    L: (d, style) => k.lineSvg(d, style),
    D: (points, style) => k.dotsSvg(points, style),
    slab: (plan, z, h, bevel = 0, steps = 4) => k.slabOf(plan, z, h, P, steps, bevel),
    cyl: (x, y, r, z, h, steps = 28, bevel = 0) => k.cylinder(x, y, r, z, h, P, steps, bevel),
    byDepth: (points) => [...points].sort((a, b) => k.depthOf([a[0], a[1], 0], P) - k.depthOf([b[0], b[1], 0], P)),
    /** A closed outline on a face of constant y (the face that looks at +y). */
    rectY: (x0, x1, y, z0, z1) => k.pathOf([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]].map(at), true),
    /** A closed outline on a face of constant x (the face that looks at +x). */
    rectX: (x, y0, y1, z0, z1) => k.pathOf([[x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]].map(at), true),
    seg: (a, b) => k.segment(a, b, P),
    /** Everything above an opening at height z: a part that rises out of the opening is clipped to this. */
    above: (ring, z) => k.extrude(ring, z, 400, P, { convex: true }).fill,
  };
}

/** Base plate on four feet, with a groove and corner screws. */
function basePlate(P, PLATE, thick = 10, foot = 5) {
  const t = tools(P);
  const out = [`<path class="iso-halo" d="${k.haloOf(PLATE, -thick - foot, thick, P)}"/>`];
  for (const [x, y] of t.byDepth(k.corners(PLATE, 20))) {
    out.push(t.S(t.cyl(x, y, 7, -thick - foot, 1.6), { tone: "lo" }));
    out.push(t.S(t.cyl(x, y, 5.4, -thick - foot + 1.6, foot - 1.6), { tone: "mid" }));
  }
  out.push(t.S(k.slabOf(PLATE, -thick, thick, P, 8, 1.6), { tone: "mid" }));
  out.push(t.L(k.planOutline(k.insetPlan(PLATE, 5), 0, P), { tone: "faint" }));
  const screws = k.corners(PLATE, 11);
  out.push(t.L(screws.map(([x, y]) => k.ring(x, y, 2.2, 0, P, 16)).join(""), { tone: "lo" }));
  out.push(t.D(screws.map(([x, y]) => t.at([x, y, 0])), { size: 0.5 }));
  return out.join("");
}

/** A label plate with three rule lines that stand for printed text. */
function labelPlate(P, plan) {
  const t = tools(P);
  const out = [t.S(t.slab(plan, 0, 0.8), { tone: "lo", crease: "none" })];
  out.push(t.L(k.planOutline(k.insetPlan(plan, 1.6), 0.8, P), { tone: "faint" }));
  [0.72, 0.5, 0.6].forEach((share, row) => {
    const y = plan.y + 4.2 + row * 3.4;
    out.push(t.L(k.lineOnTop([plan.x + 4, y], [plan.x + 4 + (plan.w - 8) * share, y], 0.8, P), { tone: "lo", free: true }));
  });
  out.push(t.D([t.at([plan.x + 2, plan.y + 2, 0.8]), t.at([plan.x + plan.w - 2, plan.y + plan.d - 2, 0.8])], { size: 0.4 }));
  return out.join("");
}

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Fig 1 · the recorder bench. One card is one action the agent takes. It leaves the terminal, passes the gate,
// is stamped by the press (a signed record) and lands on the scale. The dial rises only from landed cards and
// stops at the L2 pin (docs: the highest level a question can reach today). The gate closes only in control mode.
// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function recorder() {
  const W = 640, H = 372;
  const PLATE = { x: -148, y: -60, w: 294, d: 128, r: 8 };
  const TZ = 20;                       // track height
  const CARD = { x: -9, y: 27, w: 18, d: 14, r: 1.5 };
  const CARD_H = 1.4;
  const CARDS = 5;
  const X0 = -104, XG = -61, XB = -84, XP = -10, XS = 86;   // start, gate plane, blocked stop, press, scale
  const RAM = { x: XP, y: 34, r: 3.4, rest: 32, down: TZ + CARD_H };
  const SHUT = { up: 30, down: TZ + 1.6, h: 18 };
  const PLAT = { plan: { x: 75, y: 23, w: 22, d: 22, r: 2 }, top: 13, thick: 7, sink: 0.8 };
  const HOUSE_TOP = 6;
  const DIAL = { x: 117, y: 34, r: 12.5, z: HOUSE_TOP, h: 6 };
  const DIAL_TOP = DIAL.z + DIAL.h;
  const A0 = -0.75 * Math.PI, SPAN = 1.5 * Math.PI;
  const A_PIN = A0 + (2 / 5) * SPAN;   // the L2 mark
  const NEEDLE = 9.2;

  const P = k.fitProjection(
    [...k.boxCorners(PLATE, -15, 0), [RAM.x, RAM.y, 84], [-134, -52, 40], [XG, 14, 58]],
    W, H, { pad: 18, azimuth: 52 },
  );
  const t = tools(P);
  const { S, L, D, at } = t;
  const out = [];

  // 1 · base
  out.push(basePlate(P, PLATE));
  const strip = { x: -122, y: 58, w: 196, d: 6, r: 1 };
  out.push(S(t.slab(strip, 0, 0.6, 0, 3), { tone: "lo", crease: "none" }));
  const ticks = k.topTicks(strip.x + 4, strip.x + strip.w - 4, 4, 5, strip.y + 0.6, 0.6, [1.8, 3.4], P);
  out.push(L(ticks.minor, { tone: "lo" }), L(ticks.major, { tone: "mid" }));
  out.push(D([at([strip.x + 2, strip.y + 3, 0.6]), at([strip.x + strip.w - 2, strip.y + 3, 0.6])], { size: 0.4 }));
  out.push(labelPlate(P, { x: 84, y: -50, w: 44, d: 16, r: 1.5 }));

  // 2 · back row: the agent's terminal, its keyboard, the hook, the gate's back post, the press column
  const TERM = { x: -134, y: -52, w: 36, d: 34, r: 3 };
  out.push(S(t.slab(TERM, 0, 4, 0.6), { tone: "mid" }));
  out.push(S(t.slab(k.insetPlan(TERM, 1), 4, 32, 1), { tone: "mid" }));
  const face = TERM.y + TERM.d - 1;
  out.push(L(t.rectY(TERM.x + 5, TERM.x + TERM.w - 5, face, 12, 31), { tone: "lo" }));
  out.push(L(t.rectY(TERM.x + 7, TERM.x + TERM.w - 7, face, 14, 29), { tone: "faint" }));
  [26, 23, 20].forEach((z, row) => out.push(L(t.seg([TERM.x + 9, face, z], [TERM.x + 9 + [14, 9, 11][row], face, z]), { tone: "lo", free: true })));
  out.push(D([at([TERM.x + 9.6, face, 17])], { size: 0.7, tone: "hi" }));
  out.push(D([at([TERM.x + TERM.w - 7, face, 8])], { size: 0.5, tone: "hi" }));
  const side = TERM.x + TERM.w - 1;
  for (const z of [14, 18, 22, 26]) out.push(L(t.rectX(side, TERM.y + 8, TERM.y + 24, z, z + 1.4), { tone: "faint" }));
  out.push(L(k.planOutline(k.insetPlan({ ...k.insetPlan(TERM, 1) }, 4), 36, P), { tone: "faint" }));
  const KEYS = { x: -132, y: -13, w: 32, d: 12, r: 1.5 };
  out.push(S(t.slab(KEYS, 0, 2.4, 0.4), { tone: "mid" }));
  out.push(D(k.dotGrid(KEYS.x + 3.5, KEYS.y + 3, 9, 3, 3.1, 2.4, P), { size: 0.45, tone: "mid" }));
  const HOOK = { x: -119, y: 11, w: 12, d: 9, r: 1.5 };
  out.push(S(t.slab(HOOK, 0, 30, 0.5), { tone: "mid" }));
  out.push(L(k.sideSeam(HOOK, 6, P, 4), { tone: "faint" }));
  out.push(k.wireSvg(at([TERM.x + TERM.w - 1, -30, 6]), at([HOOK.x + HOOK.w, 15, 3]), { via: [at([-90, -30, 0]), at([-90, 15, 0])], tone: "mid", flow: true, size: 1.1 }));

  const POST_B = { x: XG - 3, y: 14, w: 6, d: 6, r: 1 };
  const POST_F = { x: XG - 3, y: 48, w: 6, d: 6, r: 1 };
  out.push(S(t.slab({ x: XG - 5, y: 12, w: 10, d: 10, r: 1.5 }, 0, 3, 0.4), { tone: "mid" }));
  out.push(S(t.slab(POST_B, 3, 47, 0.4), { tone: "mid" }));

  const PBASE = { x: -24, y: -8, w: 28, d: 24, r: 2.5 };
  out.push(S(t.slab(PBASE, 0, 8, 0.8), { tone: "mid" }));
  out.push(D(k.corners(PBASE, 3.5).map(([x, y]) => at([x, y, 8])), { size: 0.45 }));
  out.push(S(t.cyl(XP, 4, 6.4, 8, 3), { tone: "mid" }));
  out.push(S(t.cyl(XP, 4, 4.4, 11, 39), { tone: "mid", crease: "none" }));
  out.push(L([22, 34].map((z) => k.sideArc(XP, 4, 4.4, z, P, 16)).join(""), { tone: "faint" }));

  // 3 · the track bed on three pedestals, the scale housing and its platform
  for (const x of [-116, -30, 56]) out.push(S(t.slab({ x, y: 25, w: 10, d: 18, r: 1.5 }, 0, 14, 0.4), { tone: "mid" }));
  const BED = { x: -122, y: 22, w: 192, d: 24, r: 1.5 };
  out.push(S(t.slab(BED, 14, TZ - 14, 0.5), { tone: "mid" }));
  for (const y of [BED.y + 1.2, BED.y + BED.d - 3.6]) {
    out.push(S(t.slab({ x: BED.x + 2, y, w: BED.w - 2, d: 2.4, r: 0.6 }, TZ, 1.5, 0, 2), { tone: "mid", crease: "none" }));
    out.push(D([-112, -70, -28, 14, 56].map((x) => at([x, y + 1.2, TZ + 1.5])), { size: 0.35, tone: "lo" }));
  }
  out.push(S(t.slab({ x: BED.x, y: BED.y, w: 3, d: BED.d, r: 0.8 }, TZ, 4, 0.3, 2), { tone: "mid" }));

  const HOUSE = { x: 70, y: 14, w: 66, d: 40, r: 3 };
  out.push(S(t.slab(HOUSE, 0, HOUSE_TOP, 0.8), { tone: "mid" }));
  out.push(D(k.corners(HOUSE, 3).map(([x, y]) => at([x, y, HOUSE_TOP])), { size: 0.45 }));
  const well = k.insetPlan(PLAT.plan, -1.2);
  out.push(L(k.planOutline(well, HOUSE_TOP, P, 4), { tone: "lo" }));
  out.push(`<clipPath id="fig1-well"><path d="${t.above(k.ringOf(well, 4), HOUSE_TOP)}"/></clipPath>`);
  out.push(`<g clip-path="url(#fig1-well)"><g data-part="platform">${
    S(t.slab(PLAT.plan, PLAT.top - PLAT.thick, PLAT.thick, 0.5), { tone: "hi", crease: "lo" })
    + L(k.planOutline(k.insetPlan(PLAT.plan, 2.4), PLAT.top, P, 4), { tone: "faint" })
  }</g></g>`);

  // 4 · the cards
  for (let index = 0; index < CARDS; index++) {
    const body = S(t.slab(CARD, TZ, CARD_H, 0, 3), { tone: "hi", lit: true, crease: "none" })
      + L(k.lineOnTop([CARD.x + 2.5, CARD.y + 3.4], [CARD.x + 8.5, CARD.y + 3.4], TZ + CARD_H, P) + k.lineOnTop([CARD.x + 2.5, CARD.y + 6.4], [CARD.x + 6.5, CARD.y + 6.4], TZ + CARD_H, P), { tone: "mid", free: true })
      + `<g data-seal opacity="0">${L(k.ring(CARD.x + 12.6, CARD.y + 9.4, 2.7, TZ + CARD_H, P, 20), { tone: "lit" })}${D([at([CARD.x + 12.6, CARD.y + 9.4, TZ + CARD_H])], { size: 0.8, tone: "hi" })}</g>`;
    out.push(`<g data-part="card" opacity="0">${body}</g>`);
  }

  // 5 · front and above: hook arm, gate, press head and ram, dial
  out.push(S(t.slab({ x: HOOK.x + 3, y: HOOK.y + 2, w: 6, d: 27, r: 1.2 }, 27, 3, 0.3, 3), { tone: "mid" }));
  out.push(D([at([HOOK.x + 6, 34, 30])], { size: 0.6, tone: "hi" }));

  const shutter = S(t.slab({ x: XG - 1.2, y: 21, w: 2.4, d: 26, r: 0.4 }, SHUT.up, SHUT.h, 0, 2), { tone: "hi", crease: "lo" })
    + L(t.rectX(XG + 1.2, 25, 43, SHUT.up + 3, SHUT.up + SHUT.h - 3), { tone: "faint" })
    + D([at([XG + 1.2, 34, SHUT.up + SHUT.h / 2])], { size: 0.7, tone: "mid" });
  out.push(`<g data-part="shutter">${shutter}</g>`);
  out.push(S(t.slab({ x: XG - 5, y: 46, w: 10, d: 10, r: 1.5 }, 0, 3, 0.4), { tone: "mid" }));
  out.push(S(t.slab(POST_F, 3, 47, 0.4), { tone: "mid" }));
  out.push(S(t.slab({ x: XG - 4, y: 12.5, w: 8, d: 43, r: 1.2 }, 50, 5, 0.5), { tone: "mid" }));
  out.push(D([at([XG, 17, 55]), at([XG, 51, 55])], { size: 0.5 }));

  const HEAD = { x: XP - 7.5, y: -4, w: 15, d: 46, r: 2.5 };
  const ram = t.cyl(RAM.x, RAM.y, RAM.r, RAM.rest + 2.4, 50, 24);
  const hole = k.circleRing(RAM.x, RAM.y, RAM.r + 0.1, 24);
  out.push(`<g data-part="ram">${S(t.cyl(RAM.x, RAM.y, 5.6, RAM.rest, 2.4, 28), { tone: "hi", crease: "lo" })}${S(ram, { tone: "hi", crease: "none" })}</g>`);
  out.push(S(t.slab(HEAD, 50, 8, 0.8), { tone: "mid" }));
  out.push(L(k.ring(XP, 4, 5.4, 58, P, 24), { tone: "lo" }));
  out.push(S(t.cyl(XP, 4, 4.4, 58, 3.5), { tone: "mid" }));
  out.push(L(k.ring(RAM.x, RAM.y, RAM.r + 1.4, 58, P, 24), { tone: "lo" }));
  out.push(D([at([HEAD.x + 3, 16, 58]), at([HEAD.x + HEAD.w - 3, 16, 58])], { size: 0.45 }));
  out.push(`<clipPath id="fig1-ram"><path d="${t.above(hole, 58)}"/></clipPath>`);
  const knobZ = RAM.rest + 2.4 + 50;
  out.push(`<g clip-path="url(#fig1-ram)"><g data-part="ram">${S(ram, { tone: "hi", crease: "none" })}${S(t.cyl(RAM.x, RAM.y, 5.2, knobZ, 4, 28), { tone: "hi", crease: "lo" })}${L(k.knurl(RAM.x, RAM.y, 5.2, knobZ, knobZ + 4, 28, P), { tone: "lo" })}</g></g>`);
  out.push(S(t.slab({ x: HEAD.x + HEAD.w, y: 31, w: 16, d: 3, r: 1.2 }, 52.5, 3, 0, 3), { tone: "mid", crease: "none" }));
  out.push(S(t.cyl(HEAD.x + HEAD.w + 17, 32.5, 2.8, 51.5, 5, 20), { tone: "mid" }));

  out.push(S(t.cyl(DIAL.x, DIAL.y, DIAL.r, DIAL.z, DIAL.h, 56, 0.8), { tone: "hi", crease: "lo" }));
  out.push(L(k.knurl(DIAL.x, DIAL.y, DIAL.r, DIAL_TOP - 2.6, DIAL_TOP, 64, P, 0.3), { tone: "lo" }));
  out.push(L(k.sideArc(DIAL.x, DIAL.y, DIAL.r, DIAL_TOP - 2.6, P, 36), { tone: "faint" }));
  out.push(L(k.ring(DIAL.x, DIAL.y, DIAL.r - 1.6, DIAL_TOP, P, 56), { tone: "lo" }));
  const marks = k.radialTicks(DIAL.x, DIAL.y, DIAL.r - 2.2, 25, 5, DIAL_TOP, [1.1, 2.6], P, A0, SPAN);
  out.push(L(marks.minor, { tone: "lo" }), L(marks.major, { tone: "hi" }));
  const pin = [DIAL.x + Math.sin(A_PIN) * 6.6, DIAL.y - Math.cos(A_PIN) * 6.6];
  out.push(S(t.cyl(pin[0], pin[1], 0.95, DIAL_TOP, 1.8, 12), { tone: "hi", crease: "none" }));
  out.push(S(t.slab({ x: DIAL.x + DIAL.r - 1, y: DIAL.y - 2.2, w: 4.6, d: 4.4, r: 1.2 }, DIAL.z + 1, 4, 0, 3), { tone: "mid" }));
  out.push(L(k.ring(DIAL.x, DIAL.y, 1.5, DIAL_TOP, P, 14), { tone: "mid" }));
  const centre = at([DIAL.x, DIAL.y, DIAL_TOP + 0.2]);
  const needleAt = (a) => k.lineOnTop([DIAL.x - Math.sin(a) * 2.6, DIAL.y + Math.cos(a) * 2.6], [DIAL.x + Math.sin(a) * NEEDLE, DIAL.y - Math.cos(a) * NEEDLE], DIAL_TOP + 0.2, P);
  out.push(`<path data-part="needle" class="iso-line" data-tone="lit" data-free="start" d="${needleAt(A0)}"/>`);

  const label = "A bench with four stations along one track. A terminal on the left stands for your agent. A card for each action leaves it, passes a gate, is stamped by a press, and lands on a scale. The scale's dial rises with each stamped card and stops at a pin on the L2 mark.";
  const svg = k.figureSvg({ width: W, height: H, label, body: out });
  const model = {
    X: vec(P, [1, 0, 0]), Z: vec(P, [0, 0, 1]),
    ex: vec(P, [1, 0, 0]), ey: vec(P, [0, 1, 0]), centre: centre.map(round),
    x0: X0, xb: XB, xp: XP, xs: XS,
    ram: RAM.rest - RAM.down, shut: SHUT.up - SHUT.down,
    drop: TZ - PLAT.top, cardH: CARD_H, sink: PLAT.sink,
    a0: round(A0), aPin: round(A_PIN - 0.13), needle: NEEDLE, tail: 2.6, cards: CARDS,
  };
  return {
    name: "recorder", model, svg,
    fig: "Fig 1", title: "From action to score", hint: "Scroll to run it", readout: "0 records",
    keys: [
      { mark: "lit", label: "A card: one action your agent takes" },
      { mark: "raised", label: "Press: signs the record" },
      { mark: "flat", label: "Pin on the dial: L2, the highest level today" },
    ],
    caption: "An illustration of the flow, not a measured score. The gate closes only when you give AMC rules, for Claude Code and Gemini CLI.",
    stage: `role="group" aria-label="Recorder bench. It plays as you scroll."`,
  };
}

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Fig 2 · the height gauge. One worked example (blog/the-84-point-gap.html): the paperwork scored 100 and the
// recorded behaviour scored 16. Both piles ride one carriage under one gauge, on one ruler: 0.6 units a point.
// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function gauge() {
  const W = 640, H = 430;
  const PLATE = { x: -112, y: -52, w: 224, d: 112, r: 8 };
  const UNIT = 0.6;
  const CLAIMED = 100, RECORDED = 16;
  const BED = 9;                         // top of the carriage, where both piles stand
  const PILES = [-34, 34];               // pile centres on the carriage, along x
  const FOOT_X = 0, FOOT_Y = 22;
  const LIFT = BED + CLAIMED * UNIT + 8;

  const P = k.fitProjection(
    [...k.boxCorners(PLATE, -15, 0), [0, -18, 96], [PILES[0] - 34, 22, BED + CLAIMED * UNIT]],
    W, H, { pad: 22, azimuth: 40 },
  );
  const t = tools(P);
  const { S, L, D, at } = t;
  const out = [basePlate(P, PLATE)];
  out.push(labelPlate(P, { x: 58, y: -44, w: 40, d: 15, r: 1.5 }));

  // the column at the back, with the ruler on the face that looks at the reader
  const COL = { x: -7, y: -24, w: 14, d: 8, r: 1.2 };
  out.push(S(t.slab({ x: -20, y: -34, w: 40, d: 28, r: 3 }, 0, 7, 0.8), { tone: "mid" }));
  out.push(D(k.corners({ x: -20, y: -34, w: 40, d: 28 }, 3.5).map(([x, y]) => at([x, y, 7])), { size: 0.45 }));
  out.push(S(t.slab(COL, 7, 86, 0.5), { tone: "mid" }));
  const face = COL.y + COL.d;
  // The kit's sideTicks run along x or y. This ruler runs up the column: one tick every 2 points.
  const minor = [], major = [];
  for (let point = 0; point <= CLAIMED; point += 2) {
    const z = BED + point * UNIT;
    (point % 10 === 0 ? major : minor).push(t.seg([COL.x + 0.9, face, z], [COL.x + 0.9 + (point % 10 === 0 ? 5 : 2.6), face, z]));
  }
  // the ticks hang from a scribed line down the ruler's edge
  out.push(L(t.seg([COL.x + 0.9, face, 7], [COL.x + 0.9, face, 93]), { tone: "lo" }));
  out.push(L(t.seg([COL.x + 5.9, face, 7], [COL.x + 5.9, face, 93]), { tone: "faint" }));
  out.push(L(minor.join(""), { tone: "lo" }), L(major.join(""), { tone: "hi" }));
  out.push(S(t.slab(k.insetPlan(COL, -1), 93, 3, 0.4), { tone: "mid" }));

  // rails, end stops and the carriage with both piles
  for (const y of [10, 31]) {
    out.push(S(t.slab({ x: -96, y, w: 192, d: 4, r: 1 }, 0, 3, 0.3, 2), { tone: "mid" }));
    out.push(D([-88, -44, 0, 44, 88].map((x) => at([x, y + 2, 3])), { size: 0.35, tone: "lo" }));
  }
  for (const x of [-101, 96]) {
    out.push(S(t.slab({ x, y: 7, w: 5, d: 31, r: 1.2 }, 0, 7, 0.4, 3), { tone: "mid" }));
    out.push(D([at([x + 2.5, 11, 7]), at([x + 2.5, 34, 7])], { size: 0.4 }));
  }
  const CAR = { x: -54, y: 6, w: 108, d: 33, r: 3 };
  const car = [`<path class="iso-halo" d="${k.haloOf(k.insetPlan(CAR, 3), 3, 0.1, P)}" style="filter:blur(4px)"/>`];
  car.push(S(t.slab(CAR, 3, BED - 3, 0.6), { tone: "mid" }));
  car.push(D([-46, -30, -14, 14, 30, 46].map((x) => at([x, CAR.y + CAR.d - 2.4, BED])), { size: 0.4, tone: "lo" }));
  car.push(S(t.cyl(CAR.x + CAR.w - 8, CAR.y + CAR.d + 3.4, 3, 3, 5, 18), { tone: "mid" }));
  car.push(L(k.knurl(CAR.x + CAR.w - 8, CAR.y + CAR.d + 3.4, 3, 3, 8, 18, P), { tone: "lo" }));
  // paperwork: fifty loose sheets, a point each two, none quite square on the next
  const SHEET = { w: 30, d: 22 };
  for (let sheet = 0; sheet < 25; sheet++) {
    const dx = ((sheet * 37) % 7 - 3) * 0.45, dy = ((sheet * 53) % 5 - 2) * 0.45;
    const plan = { x: PILES[0] - SHEET.w / 2 + dx, y: FOOT_Y - SHEET.d / 2 + dy, w: SHEET.w, d: SHEET.d, r: 0.8 };
    car.push(S(t.slab(plan, BED + sheet * 4 * UNIT, 4 * UNIT, 0, 2), { tone: sheet === 24 ? "hi" : "mid", crease: "none" }));
    if (sheet === 24) [0.7, 0.45, 0.6].forEach((share, row) => car.push(L(k.lineOnTop([plan.x + 4, plan.y + 5 + row * 4], [plan.x + 4 + (plan.w - 8) * share, plan.y + 5 + row * 4], BED + CLAIMED * UNIT, P), { tone: "lo", free: true })));
  }
  // records: sixteen points of stamped cards
  const CARD = { w: 22, d: 16 };
  for (let card = 0; card < 4; card++) {
    const plan = { x: PILES[1] - CARD.w / 2, y: FOOT_Y - CARD.d / 2, w: CARD.w, d: CARD.d, r: 1.5 };
    car.push(S(t.slab(plan, BED + card * 4 * UNIT, 4 * UNIT, 0, 3), { tone: "hi", lit: true, crease: "none" }));
    if (card === 3) {
      car.push(L(k.ring(plan.x + 15.5, plan.y + 10.5, 2.8, BED + RECORDED * UNIT, P, 20), { tone: "lit" }));
      car.push(D([at([plan.x + 15.5, plan.y + 10.5, BED + RECORDED * UNIT])], { size: 0.8, tone: "hi" }));
      car.push(L(k.lineOnTop([plan.x + 3, plan.y + 4], [plan.x + 10, plan.y + 4], BED + RECORDED * UNIT, P) + k.lineOnTop([plan.x + 3, plan.y + 7.5], [plan.x + 8, plan.y + 7.5], BED + RECORDED * UNIT, P), { tone: "mid", free: true }));
    }
  }
  out.push(`<g data-part="carriage">${car.join("")}</g>`);

  // the slider on the column's face, its arm over the rails and the foot that rests on a pile (built at height 0)
  const slide = [];
  slide.push(S(t.slab({ x: -10, y: face, w: 20, d: 6, r: 1.5 }, 0, 12, 0.5), { tone: "hi", crease: "lo" }));
  slide.push(L(k.sideSeam({ x: -10, y: face, w: 20, d: 6, r: 1.5 }, 2.4, P, 4), { tone: "lit" }));
  slide.push(S(t.cyl(13, face + 3, 2.6, 3.4, 5.2, 18), { tone: "mid" }));
  slide.push(L(k.knurl(13, face + 3, 2.6, 3.4, 8.6, 16, P), { tone: "lo" }));
  slide.push(S(t.slab({ x: -3, y: face + 6, w: 6, d: FOOT_Y - face - 6 + 3, r: 1.2 }, 2.4, 4, 0.4, 3), { tone: "hi", crease: "lo" }));
  slide.push(S(t.cyl(FOOT_X, FOOT_Y, 4.2, 0, 2.4, 22), { tone: "hi", crease: "lo" }));
  slide.push(D([at([FOOT_X, FOOT_Y, 6.4])], { size: 0.6, tone: "hi" }));
  out.push(`<g data-part="slider">${slide.join("")}</g>`);

  const label = "A height gauge on a surface plate. A carriage carries two piles under the gauge: a tall pile of loose paper, 100 points high, and a short pile of stamped cards, 16 points high. The gauge foot rests on one pile at a time and reads its height on the ruler.";
  return {
    name: "gauge", svg: k.figureSvg({ width: W, height: H, label, body: out }),
    model: { X: vec(P, [1, 0, 0]), Z: vec(P, [0, 0, 1]), bed: BED, unit: UNIT, lift: LIFT, piles: PILES, claimed: CLAIMED, recorded: RECORDED },
    fig: "Fig 2", title: "Claimed and recorded", hint: "One ruler, two piles", readout: "paperwork · 100",
    keys: [
      { mark: "raised", label: "Paperwork: what the agent's documents claim" },
      { mark: "lit", label: "Records: what AMC saw the agent do" },
    ],
    caption: "One worked example, not an average across agents.",
    stage: `role="group" aria-label="Height gauge. It measures the paperwork pile, then the records pile."`,
  };
}

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Fig 3 · the pack cabinet. Seven drawers, one for each station. A drawer holds one index tab for each pack, so it
// pulls out as far as its pack count. Names and counts come from website/industry-packs.json.
// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function cabinet() {
  const data = JSON.parse(readFileSync(join(ROOT, "website/industry-packs.json"), "utf8"));
  const ORDER = ["environment", "health", "wealth", "education", "mobility", "technology", "governance"];
  const stations = ORDER.map((id) => {
    const station = data.stations.find((entry) => entry.id === id);
    if (!station) throw new Error(`industry-packs.json has no station "${id}"`);
    return { id, name: station.name.split(" /")[0], packs: station.packs.length, questions: station.packs.reduce((sum, pack) => sum + (pack.questionCount ?? pack.questions ?? 0), 0) };
  });
  if (data.stations.length !== ORDER.length) throw new Error("industry-packs.json has a station this figure does not draw");

  const W = 640, H = 340;
  const SLOT = 30, GAP = 2, TAB = 4.6;
  const CASE = { x: -(SLOT * 7 + GAP * 8) / 2, y: -50, w: SLOT * 7 + GAP * 8, d: 50, r: 2.5 };
  const FACE = CASE.y + CASE.d;         // y of the cabinet face
  const Z0 = 6, DRAWER_H = 28, CASE_H = 40;
  const longest = Math.max(...stations.map((station) => station.packs)) * TAB + 8;

  const P = k.fitProjection(
    [...k.boxCorners({ ...CASE, d: CASE.d + longest + 6 }, -6, CASE_H + 4)],
    W, H, { pad: 12, azimuth: 63, elevation: 34 },
  );
  const t = tools(P);
  const { S, L, D, at } = t;
  const out = [];
  const plinth = { x: CASE.x - 4, y: CASE.y - 4, w: CASE.w + 8, d: CASE.d + 6, r: 3 };
  out.push(`<path class="iso-halo" d="${k.haloOf({ ...plinth, d: plinth.d + 30 }, -6, 6, P)}"/>`);
  for (const [x, y] of t.byDepth(k.corners(plinth, 9))) out.push(S(t.cyl(x, y, 5, -6, 4, 20), { tone: "lo" }));
  out.push(S(t.slab(plinth, -2, 5, 0.6), { tone: "mid" }));
  out.push(S(t.slab(CASE, 3, CASE_H - 3, 0.8), { tone: "mid" }));
  out.push(L(k.planOutline(k.insetPlan(CASE, 4), CASE_H, P, 4), { tone: "faint" }));
  out.push(D(k.corners(CASE, 7).map(([x, y]) => at([x, y, CASE_H])), { size: 0.45 }));
  for (let bay = 1; bay < 7; bay++) out.push(L(k.lineOnTop([CASE.x + GAP / 2 + bay * (SLOT + GAP), CASE.y + 4], [CASE.x + GAP / 2 + bay * (SLOT + GAP), CASE.y + CASE.d - 4], CASE_H, P), { tone: "faint" }));

  const reach = [];
  stations.forEach((station, index) => {
    const x = CASE.x + GAP + index * (SLOT + GAP);
    const length = station.packs * TAB + 8;
    reach.push(length);
    // the opening on the face, and everything in front of it
    const opening = [[x, FACE, Z0], [x + SLOT, FACE, Z0], [x + SLOT, FACE, Z0 + DRAWER_H], [x, FACE, Z0 + DRAWER_H]];
    out.push(L(k.pathOf(opening.map(at), true), { tone: "lo" }));
    const hull = k.extrude([[x - 0.6, FACE - 0.2], [x + SLOT + 0.6, FACE - 0.2], [x + SLOT + 0.6, FACE + 400], [x - 0.6, FACE + 400]], Z0, DRAWER_H, P, { convex: true }).fill;
    out.push(`<clipPath id="fig3-slot-${index}"><path d="${hull}"/></clipPath>`);
    // the drawer, built shut: a tray that runs back into the case, its tabs, then the front with a pull
    const tray = { x: x + 1.5, y: FACE - length, w: SLOT - 3, d: length, r: 0.6 };
    const body = [S(t.slab(tray, Z0 + 1, DRAWER_H - 8, 0, 2), { tone: "mid" })];
    body.push(L(k.planOutline(k.insetPlan(tray, 1.6), Z0 + DRAWER_H - 7, P, 2), { tone: "faint" }));
    for (let pack = 0; pack < station.packs; pack++) {
      const y = FACE - length + 5 + pack * TAB;
      const offset = (pack % 3) * 6.2;
      body.push(S(t.slab({ x: x + 3.4, y, w: SLOT - 6.8, d: 1.1, r: 0.2 }, Z0 + DRAWER_H - 7, 3.2, 0, 1), { tone: "hi", crease: "none" }));
      body.push(S(t.slab({ x: x + 4.6 + offset, y, w: 7, d: 1.1, r: 0.2 }, Z0 + DRAWER_H - 3.8, 2.4, 0, 1), { tone: "hi", lit: true, crease: "none" }));
    }
    const front = { x: x + 0.4, y: FACE, w: SLOT - 0.8, d: 2.2, r: 0.6 };
    body.push(S(t.slab(front, Z0 + 0.4, DRAWER_H - 0.8, 0.3, 2), { tone: "hi", crease: "lo" }));
    const fy = FACE + 2.2;
    body.push(L(t.rectY(x + 7, x + SLOT - 7, fy, Z0 + 16, Z0 + 23), { tone: "lo" }));
    body.push(L(t.seg([x + 9.5, fy, Z0 + 19.5], [x + SLOT - 11, fy, Z0 + 19.5]), { tone: "mid", free: true }));
    body.push(S(t.slab({ x: x + 9, y: fy, w: SLOT - 18, d: 2.6, r: 0.8 }, Z0 + 8, 2.2, 0, 2), { tone: "mid" }));
    body.push(D([at([x + 3.4, fy, Z0 + 3.4]), at([x + SLOT - 3.4, fy, Z0 + 3.4]), at([x + 3.4, fy, Z0 + DRAWER_H - 3.4]), at([x + SLOT - 3.4, fy, Z0 + DRAWER_H - 3.4])], { size: 0.4 }));
    out.push(`<g clip-path="url(#fig3-slot-${index})"><g data-part="drawer" data-station="${station.id}">${body.join("")}</g></g>`);
  });

  const total = stations.reduce((sum, station) => sum + station.packs, 0);
  if (total !== data.packCount) throw new Error("pack counts do not add up to packCount");
  const label = `A low cabinet with seven drawers in a row, one for each industry station. Each drawer holds one index tab for each pack and pulls out as far as its pack count: ${stations.map((station) => `${station.name} ${station.packs}`).join(", ")}. ${total} packs in all.`;
  return {
    name: "cabinet", svg: k.figureSvg({ width: W, height: H, label, body: out }),
    model: { Y: vec(P, [0, 1, 0]), reach, stations, total },
    fig: "Fig 3", title: "Seven stations", hint: "Pick a station below", readout: `${total} packs · 7 stations`,
    keys: [{ mark: "lit", label: "One tab: one pack" }, { mark: "raised", label: "One drawer: one station" }],
    caption: "Self-reported questionnaires. Experimental and AI-drafted until a named expert signs them.",
    stage: `role="group" aria-label="Pack cabinet. A drawer opens when you point at its station."`,
  };
}

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Fig 4 · the module rack. Eight plug-in modules in one console: the eight tools that come with one install.
// The module for the tab you pick rises out of its slot. Names come from the page's own tabs.
// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function rack() {
  const W = 640, H = 300;
  const COUNT = 8, PITCH = 28;
  const BASE = { x: -(COUNT * PITCH + 12) / 2, y: -24, w: COUNT * PITCH + 12, d: 48, r: 4 };
  const TOP = 16, LIFT = 17, PROUD = 6;
  const P = k.fitProjection([...k.boxCorners(BASE, -6, TOP + PROUD + LIFT + 4)], W, H, { pad: 14, azimuth: 60, elevation: 32 });
  const t = tools(P);
  const { S, L, D, at } = t;
  const out = [`<path class="iso-halo" d="${k.haloOf(BASE, -6, 6, P)}"/>`];
  for (const [x, y] of t.byDepth(k.corners(BASE, 10))) {
    out.push(S(t.cyl(x, y, 5.4, -6, 2), { tone: "lo" }));
    out.push(L(k.knurl(x, y, 5.4, -6, -4, 20, P), { tone: "faint" }));
    out.push(S(t.cyl(x, y, 4, -4, 4), { tone: "mid" }));
  }
  out.push(S(t.slab(BASE, 0, TOP, 1), { tone: "mid" }));
  out.push(L(k.sideSeam(BASE, 4, P, 4), { tone: "faint" }));
  out.push(L(k.planOutline(k.insetPlan(BASE, 2.5), TOP, P, 4), { tone: "faint" }));
  const front = BASE.y + BASE.d;
  for (let index = 0; index < COUNT; index++) {
    const cx = BASE.x + 6 + PITCH / 2 + index * PITCH;
    out.push(L(t.rectY(cx - 8, cx + 8, front, 7, 11.5), { tone: "lo" }));
    out.push(L(t.seg([cx - 5.5, front, 9.2], [cx + 1.5, front, 9.2]), { tone: "mid", free: true }));
    out.push(D([at([cx + 5.5, front, 9.2])], { size: 0.6, tone: "hi" }));
  }
  out.push(D([at([BASE.x + 3, front, 3]), at([BASE.x + BASE.w - 3, front, 3]), at([BASE.x + 3, front, 13]), at([BASE.x + BASE.w - 3, front, 13])], { size: 0.45 }));
  for (let index = 0; index < COUNT; index++) {
    const x = BASE.x + 6 + index * PITCH + 3;
    const plan = { x, y: -14, w: PITCH - 6, d: 28, r: 1.6 };
    const slot = k.insetPlan(plan, -0.8);
    out.push(L(k.planOutline(slot, TOP, P, 3), { tone: "lo" }));
    out.push(`<clipPath id="fig4-slot-${index}"><path d="${t.above(k.ringOf(slot, 3), TOP)}"/></clipPath>`);
    const top = TOP + PROUD;
    const body = [S(t.slab(plan, TOP - LIFT - 2, PROUD + LIFT + 2, 0.5, 3), { tone: "hi", lit: true, crease: "lo" })];
    const fy = plan.y + plan.d;
    body.push(L(t.rectY(plan.x + 3, plan.x + plan.w - 3, fy, top - 16, top - 4), { tone: "lo" }));
    // the module's number, as dots on its face: one for the first tool, eight for the last
    body.push(D(Array.from({ length: index + 1 }, (_, dot) => at([plan.x + 5.5 + (dot % 4) * 3.7, fy, top - 7.5 - Math.floor(dot / 4) * 4])), { size: 0.55, tone: "hi" }));
    body.push(L(k.planOutline(k.insetPlan(plan, 2.4), top, P, 3), { tone: "faint" }));
    body.push(S(t.slab({ x: plan.x + 6, y: -3, w: plan.w - 12, d: 6, r: 1.2 }, top, 2, 0, 3), { tone: "hi", crease: "lo" }));
    out.push(`<g clip-path="url(#fig4-slot-${index})"><g data-part="module">${body.join("")}</g></g>`);
  }
  const label = "A console with eight plug-in modules in a row, one for each tool that comes with AMC: Score, Shield, Enforce, Vault, Watch, Comply, Fleet and Passport. The module for the selected tool stands higher than the others.";
  return {
    name: "rack", svg: k.figureSvg({ width: W, height: H, label, body: out }),
    model: { Z: vec(P, [0, 0, 1]), lift: LIFT, count: COUNT },
    fig: "Fig 4", title: "Eight tools, one install", hint: "Pick a tab below", readout: "amc score",
    keys: [{ mark: "lit", label: "A module: one tool" }, { mark: "raised", label: "The console: one install" }],
    caption: "",
    stage: `role="group" aria-label="Module rack. The module for the tab you pick rises."`,
  };
}

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Fig 5 · the forge line. One pallet carries the agent through four stations. A gate stands after each station and
// opens only when its key turns: the approval of the exact version in front of the approver.
// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function forge() {
  const W = 640, H = 372;
  const PLATE = { x: -150, y: -56, w: 300, d: 118, r: 8 };
  const TZ = 16;
  const STATIONS = [-108, -44, 20, 84];
  const GATES = STATIONS.map((x) => x + 31);
  const SHUT = { up: 27, down: TZ + 1.6, h: 16 };
  const X0 = -138;
  const P = k.fitProjection([...k.boxCorners(PLATE, -15, 0), [STATIONS[0], 0, 64], [GATES[3], 12, 52]], W, H, { pad: 18, azimuth: 52 });
  const t = tools(P);
  const { S, L, D, at } = t;
  const out = [basePlate(P, PLATE)];
  const strip = { x: -128, y: 52, w: 256, d: 6, r: 1 };
  out.push(S(t.slab(strip, 0, 0.6, 0, 3), { tone: "lo", crease: "none" }));
  const ticks = k.topTicks(strip.x + 4, strip.x + strip.w - 4, 4, 5, strip.y + 0.6, 0.6, [1.8, 3.4], P);
  out.push(L(ticks.minor, { tone: "lo" }), L(ticks.major, { tone: "mid" }));
  out.push(labelPlate(P, { x: 92, y: -50, w: 42, d: 15, r: 1.5 }));

  // back row: one column for each station, one back post for each gate
  STATIONS.forEach((x, index) => {
    out.push(S(t.slab({ x: x - 10, y: -22, w: 20, d: 20, r: 2.5 }, 0, 6, 0.6), { tone: "mid" }));
    out.push(D(k.corners({ x: x - 10, y: -22, w: 20, d: 20 }, 3).map(([px, py]) => at([px, py, 6])), { size: 0.4 }));
    out.push(S(t.cyl(x, -12, 4, 6, 40, 24), { tone: "mid", crease: "none" }));
    out.push(L([18, 30].map((z) => k.sideArc(x, -12, 4, z, P, 14)).join(""), { tone: "faint" }));
    out.push(S(t.slab({ x: GATES[index] - 4.5, y: 4, w: 9, d: 9, r: 1.5 }, 0, 3, 0.4), { tone: "mid" }));
    out.push(S(t.slab({ x: GATES[index] - 2.6, y: 6, w: 5.2, d: 5.2, r: 1 }, 3, 41, 0.3), { tone: "mid" }));
  });

  // the track
  for (const x of [-132, -66, 0, 66, 124]) out.push(S(t.slab({ x: x - 4, y: 16, w: 8, d: 18, r: 1.5 }, 0, 11, 0.4), { tone: "mid" }));
  const BED = { x: -142, y: 13, w: 284, d: 24, r: 1.5 };
  out.push(S(t.slab(BED, 11, TZ - 11, 0.5), { tone: "mid" }));
  for (const y of [BED.y + 1.2, BED.y + BED.d - 3.6]) out.push(S(t.slab({ x: BED.x + 2, y, w: BED.w - 4, d: 2.4, r: 0.6 }, TZ, 1.5, 0, 2), { tone: "mid", crease: "none" }));

  // the pallet and the four things it gains, one at each station
  const pal = [S(t.slab({ x: -11, y: 17.5, w: 22, d: 15, r: 1.5 }, TZ, 2, 0.3, 3), { tone: "hi", lit: true, crease: "lo" })];
  const gains = [
    L(k.planOutline({ x: -8, y: 20, w: 16, d: 10, r: 1 }, TZ + 2, P, 3) + k.lineOnTop([-5.5, 23], [3, 23], TZ + 2, P) + k.lineOnTop([-5.5, 26.5], [0.5, 26.5], TZ + 2, P), { tone: "lit", free: true }),
    S(t.slab({ x: -7, y: 21, w: 9, d: 8, r: 1 }, TZ + 2, 5, 0.3, 3), { tone: "hi", lit: true, crease: "lo" }),
    S(t.cyl(5.5, 25, 2.6, TZ + 2, 4, 16), { tone: "hi", lit: true, crease: "lo" }) + L(k.knurl(5.5, 25, 2.6, TZ + 2, TZ + 6, 14, P), { tone: "lo" }),
    D([at([-2.5, 25, TZ + 7])], { size: 1.3, tone: "hi" }) + L(k.ring(-2.5, 25, 2.2, TZ + 7, P, 16), { tone: "lit" }),
  ];
  gains.forEach((gain) => pal.push(`<g data-gain opacity="0">${gain}</g>`));
  out.push(`<g data-part="pallet">${pal.join("")}</g>`);

  // above and in front: station arms with their tools, then the gates and their keys
  const centres = [];
  STATIONS.forEach((x, index) => {
    out.push(S(t.slab({ x: x - 5, y: -17, w: 10, d: 46, r: 2 }, 40, 6, 0.6), { tone: "mid" }));
    out.push(S(t.cyl(x, -12, 4.6, 46, 3, 24), { tone: "mid" }));
    out.push(D([at([x, 2, 46]), at([x, 14, 46])], { size: 0.4 }));
    const tool = [3.2, 4.4, 2.4, 3.6][index];
    out.push(S(t.cyl(x, 25, tool, 30, 10, 22), { tone: "hi", crease: "lo" }));
    out.push(S(t.cyl(x, 25, tool + 1.4, 28, 2, 22), { tone: "hi", crease: "lo" }));
    out.push(L(k.ring(x, 25, 5.4, 46, P, 20), { tone: "lo" }));
    const gx = GATES[index];
    out.push(`<g data-part="shutter">${S(t.slab({ x: gx - 1.1, y: 12.5, w: 2.2, d: 25, r: 0.4 }, SHUT.down, SHUT.h, 0, 2), { tone: "hi", crease: "lo" })}${L(t.rectX(gx + 1.1, 16.5, 33.5, SHUT.down + 3, SHUT.down + SHUT.h - 3), { tone: "faint" })}</g>`);
    out.push(S(t.slab({ x: gx - 4.5, y: 37, w: 9, d: 9, r: 1.5 }, 0, 3, 0.4), { tone: "mid" }));
    out.push(S(t.slab({ x: gx - 2.6, y: 39, w: 5.2, d: 5.2, r: 1 }, 3, 41, 0.3), { tone: "mid" }));
    out.push(S(t.slab({ x: gx - 3.6, y: 4.5, w: 7.2, d: 41.5, r: 1.2 }, 44, 4.5, 0.4), { tone: "mid" }));
    // the key: a knurled knob on a short post in front of the gate, with a pointer that turns a quarter
    const kx = gx + 9, ky = 44;
    out.push(S(t.cyl(kx, ky, 2.4, 0, 9, 16), { tone: "mid", crease: "none" }));
    out.push(S(t.cyl(kx, ky, 4.6, 9, 3.6, 24), { tone: "hi", crease: "lo" }));
    out.push(L(k.knurl(kx, ky, 4.6, 9, 12.6, 22, P), { tone: "lo" }));
    centres.push(at([kx, ky, 12.8]).map(round));
    out.push(`<path data-part="key" class="iso-line" data-tone="lit" data-free="start" d=""/>`);
  });

  const label = "A transfer line with four stations in a row: Aspire, Assemble, Adapt and Activate. A pallet carries the agent from station to station and gains one part at each. A gate stands after each station. A key beside the gate must turn before the gate lifts.";
  return {
    name: "forge", svg: k.figureSvg({ width: W, height: H, label, body: out }),
    model: { X: vec(P, [1, 0, 0]), Z: vec(P, [0, 0, 1]), ex: vec(P, [1, 0, 0]), ey: vec(P, [0, 1, 0]), keys: centres, x0: X0, stations: STATIONS, end: 138, shut: SHUT.up - SHUT.down, names: ["Aspire", "Assemble", "Adapt", "Activate"] },
    fig: "Fig 5", title: "Four stages, four approvals", hint: "Each gate needs its key", readout: "brief",
    keys: [{ mark: "lit", label: "The pallet: one agent, one version" }, { mark: "raised", label: "A gate and its key: an approval" }],
    caption: "Every record is self-reported. A signature does not show that a record is true.",
    stage: `role="group" aria-label="Forge line. The pallet waits at each gate until its key turns."`,
  };
}

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Fig 6 · the level stairs (methodology page). Six steps, L0 to L5. A self-reported claim climbs to L1 and stops.
// A record AMC observed climbs to L2 and meets a barrier: L3 to L5 are not evaluated yet.
// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function levels() {
  const W = 640, H = 380;
  const RUN = 30, RISE = 9, DEPTH = 62;
  const stepX = (level) => 60 - level * RUN;          // near edge of a step; higher steps stand further back
  const stepZ = (level) => 6 + level * RISE;
  const PLATE = { x: -128, y: -44, w: 240, d: 88, r: 8 };
  const P = k.fitProjection([...k.boxCorners(PLATE, -15, 0), [stepX(5) - RUN, -DEPTH / 2, stepZ(5) + 24]], W, H, { pad: 20, azimuth: 36 });
  const t = tools(P);
  const { S, L, D, at } = t;
  const out = [basePlate(P, PLATE)];
  out.push(labelPlate(P, { x: 64, y: 22, w: 38, d: 15, r: 1.5 }));
  for (let level = 5; level >= 0; level--) {
    const open = level <= 2;
    const plan = { x: stepX(level) - RUN, y: -DEPTH / 2, w: RUN, d: DEPTH, r: 1.2 };
    out.push(S(t.slab(plan, 0, stepZ(level), 0.5, 3), { tone: open ? "hi" : "lo", crease: open ? "lo" : "faint" }));
    out.push(L(k.lineOnTop([plan.x, 0], [plan.x + RUN, 0], stepZ(level), P), { tone: "faint" }));
    // the level's number, as dots on the riser
    const z = stepZ(level) - 4.5;
    out.push(D(Array.from({ length: level }, (_, dot) => at([stepX(level), -DEPTH / 2 + 8 + dot * 4, z])), { size: 0.6, tone: open ? "hi" : "lo" }));
    if (level === 3) {
      // the barrier on the edge of L3
      const bx = stepX(3) - 3;
      for (const y of [-DEPTH / 2 + 4, DEPTH / 2 - 4]) {
        out.push(S(t.cyl(bx, y, 2.6, stepZ(3), 1.6, 16), { tone: "mid" }));
        out.push(S(t.cyl(bx, y, 1.5, stepZ(3) + 1.6, 15, 14), { tone: "mid", crease: "none" }));
        out.push(S(t.cyl(bx, y, 2.1, stepZ(3) + 16.6, 1.6, 14), { tone: "mid" }));
      }
      out.push(S(t.slab({ x: bx - 1, y: -DEPTH / 2 + 4, w: 2, d: DEPTH - 8, r: 0.8 }, stepZ(3) + 11, 3, 0, 2), { tone: "hi", crease: "lo" }));
    }
  }
  const puck = (y, lit) => S(t.cyl(stepX(0) - RUN / 2, y, 6, stepZ(0), 3.4, 26, 0.5), { tone: "hi", lit, crease: "lo" })
    + L(k.ring(stepX(0) - RUN / 2, y, 3.4, stepZ(0) + 3.4, P, 20), { tone: lit ? "lit" : "mid" })
    + D([at([stepX(0) - RUN / 2, y, stepZ(0) + 3.4])], { size: 0.7, tone: "hi" });
  out.push(`<g data-part="claim">${puck(-15, false)}</g>`);
  out.push(`<g data-part="record">${puck(15, true)}</g>`);
  const label = "Six steps, L0 at the front and L5 at the back. Two pucks start on L0. The plain puck, a self-reported claim, climbs to L1 and stops. The green puck, a record AMC observed, climbs to L2 and stops at a barrier. The steps for L3, L4 and L5 are dim: AMC does not evaluate them yet.";
  return {
    name: "levels", svg: k.figureSvg({ width: W, height: H, label, body: out }),
    model: { X: vec(P, [1, 0, 0]), Z: vec(P, [0, 0, 1]), run: RUN, rise: RISE },
    fig: "Fig", title: "How high a record can go", hint: "L0 at the front", readout: "both start at L0",
    keys: [{ mark: "raised", label: "Self-reported: L1 at most" }, { mark: "lit", label: "Observed by AMC: L2, the highest level today" }, { mark: "dim", label: "L3 to L5: not evaluated yet" }],
    caption: "",
    stage: `role="group" aria-label="Level stairs. A self-reported claim stops at L1. An observed record stops at L2."`,
  };
}

const FIGURES = [recorder, gauge, cabinet, rack, forge, levels];

function render(figure) {
  const body = `<div class="iso-stage" ${figure.stage}>${figure.svg}</div>`;
  const html = k.plateHtml({ fig: figure.fig, title: figure.title, hint: figure.hint, readout: figure.readout, keys: figure.keys, caption: figure.caption, body });
  const model = JSON.stringify(figure.model).replace(/&/g, "&amp;").replace(/'/g, "&#39;");
  return html.replace('<figure class="iso-figure"', `<figure class="iso-figure iso" data-figure="${figure.name}" data-model='${model}'`);
}

const built = FIGURES.map((make) => make());
const args = process.argv.slice(2);
const OUT = join(ROOT, "website/figures");

const preview = args.indexOf("--preview");
if (preview !== -1) {
  const dir = resolve(args[preview + 1]);
  mkdirSync(dir, { recursive: true });
  for (const figure of built) {
    const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${figure.title}</title><base href="../"><link rel="stylesheet" href="brand.css"><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="anatomy.css"></head><body><main data-story style="max-width:1100px;margin:20px auto;padding:0 16px"><div data-figure-src="figures/${figure.name}.json"></div></main><script src="anatomy.js"></script></body></html>`;
    writeFileSync(join(dir, `figure-${figure.name}.html`), page);
  }
}

let stale = false;
for (const figure of built) {
  const file = join(OUT, `${figure.name}.json`);
  const next = JSON.stringify({ name: figure.name, html: render(figure) }) + "\n";
  let current = "";
  try { current = readFileSync(file, "utf8"); } catch { /* not written yet */ }
  if (current === next) continue;
  stale = true;
  if (!args.includes("--check")) { mkdirSync(OUT, { recursive: true }); writeFileSync(file, next); console.log(`wrote website/figures/${figure.name}.json`); }
}
if (args.includes("--check") && stale) { console.error("website/figures is stale: run npm run gen-website-figures"); process.exitCode = 1; }
