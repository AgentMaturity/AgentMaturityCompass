// The one light of a page and the land it falls on. The light stands behind the element marked data-lamp and follows
// it. data-lamp="1.2" makes it wider. Without a lamp the light rises from below (base.css, .world.rise).
// The land is drawn in code: no picture file, and one drawing for both looks, in the colours of tokens.css.

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/** Where an element stands inside another one, in the pixels of the style sheets. The page may be zoomed (base.css). */
function placeIn(element, root) {
  const outer = root.getBoundingClientRect();
  const inner = element.getBoundingClientRect();
  const zoom = outer.width / root.offsetWidth || 1;
  return { x: (inner.left - outer.left) / zoom, y: (inner.top - outer.top) / zoom, w: inner.width / zoom, h: inner.height / zoom };
}

/** Puts the light behind the first lamp that can be seen, and returns that lamp. */
function aim(world) {
  const lamp = [...world.querySelectorAll("[data-lamp]")].find((element) => element.getClientRects().length);
  world.classList.toggle("rise", !lamp);
  if (!lamp) return undefined;
  const { x, y, w, h } = placeIn(lamp, world);
  const wider = 1.02 * (Number(lamp.dataset.lamp) || 1);
  const light = { "--lx": x + w / 2, "--ly": y + h / 2, "--lw": clamp(w * wider, 300, 940), "--lh": clamp(h * wider, 260, 700) };
  for (const [name, value] of Object.entries(light)) world.style.setProperty(name, `${Math.round(value)}px`);
  return lamp;
}

/** Keeps the light behind its lamp, and the land as large as the page. `redraw` is for a change of the colours. */
export function lightUp(world) {
  const field = world.querySelector(".field");
  const sizeNow = () => `${field.clientWidth} ${field.clientHeight} ${devicePixelRatio}`;
  let lamp;
  let drawn = "";
  let frame = 0;
  let settle = 0;
  const redraw = () => {
    drawn = sizeNow();
    drawLand(field);
  };
  const look = () => {
    frame = 0;
    const next = aim(world);
    if (next !== lamp) {
      if (lamp) sizes.unobserve(lamp);
      if (next) sizes.observe(next);
      lamp = next;
    }
    // A window that is being pulled larger changes with every frame. The land waits until it has settled.
    clearTimeout(settle);
    if (sizeNow() !== drawn) settle = setTimeout(redraw, 160);
  };
  const soon = () => { frame ||= requestAnimationFrame(look); };
  const sizes = new ResizeObserver(soon);
  sizes.observe(world);
  new MutationObserver(soon).observe(world, { childList: true, subtree: true });
  redraw();
  look();
  return { redraw };
}

/* ---- the land: hills made of gradient noise, lit from the top right, with contour lines ---- */

const CELL = 4; // pixels between two points whose height is known
const HILL = 360; // pixels: a larger number makes wider hills
const FIRST_LINE = 0.118;
const LINE_STEP = 0.03;

/** Every corner of a coarse grid pulls the land in one direction. The same corner always pulls the same way, so the
    land is the same on every page and at every visit. Worked out once, because the sine is the slow part. */
const CORNERS = 128;
let pulls;
function readPulls() {
  const table = new Float32Array(CORNERS * CORNERS * 2);
  for (let at = 0; at < CORNERS * CORNERS; at += 1) {
    const chance = Math.sin((at % CORNERS) * 127.1 + Math.floor(at / CORNERS) * 311.7) * 43758.5453;
    const angle = (chance - Math.floor(chance)) * 2 * Math.PI;
    table[at * 2] = Math.cos(angle);
    table[at * 2 + 1] = Math.sin(angle);
  }
  return table;
}
function pull(cornerX, cornerY, dx, dy) {
  const at = ((cornerY % CORNERS) * CORNERS + (cornerX % CORNERS)) * 2;
  return pulls[at] * dx + pulls[at + 1] * dy;
}

const smooth = (t) => t * t * t * (t * (t * 6 - 15) + 10);
/** Between about -0.7 and 0.7. Takes positive places only. */
function noise(x, y) {
  const left = Math.floor(x);
  const top = Math.floor(y);
  const dx = x - left;
  const dy = y - top;
  const across = smooth(dx);
  const above = pull(left, top, dx, dy) * (1 - across) + pull(left + 1, top, dx - 1, dy) * across;
  const below = pull(left, top + 1, dx, dy - 1) * (1 - across) + pull(left + 1, top + 1, dx - 1, dy - 1) * across;
  return above + (below - above) * smooth(dy);
}

/** Bending the place first makes the hills flow, so nothing lines up with the window. */
function heightAt(x, y) {
  const bentX = x + 0.55 * noise(x * 0.9 + 11, y * 0.9);
  const bentY = y + 0.55 * noise(x * 0.9, y * 0.9 + 17);
  return 0.62 + 0.62 * noise(bentX * 0.8, bentY * 0.8) + 0.2 * noise(bentX * 1.9 + 5, bentY * 1.9)
    + 0.02 * noise(bentX * 5.2, bentY * 5.2 + 3);
}

/** The heights of all points, one point more than the canvas needs on every side. */
function landOf(width, height) {
  pulls ??= readPulls();
  const columns = Math.ceil(width / CELL) + 3;
  const rows = Math.ceil(height / CELL) + 3;
  const heights = new Float32Array(columns * rows);
  for (let at = 0; at < heights.length; at += 1) {
    heights[at] = heightAt((at % columns - 1) * CELL / HILL + 6.3, (Math.floor(at / columns) - 1) * CELL / HILL + 2.2);
  }
  return { columns, rows, heights };
}

/** Slopes that look to the light take its colour, the others lie in the shade. */
function drawSlopes(pen, { columns, rows, heights }, lit, shade, force) {
  const small = document.createElement("canvas");
  small.width = columns;
  small.height = rows;
  const smallPen = small.getContext("2d");
  const image = smallPen.createImageData(columns, rows);
  for (let at = columns + 1; at < heights.length - columns - 1; at += 1) {
    if (at % columns === 0 || at % columns === columns - 1) continue; // no neighbour on one side
    const slope = ((heights[at + 1] - heights[at - 1]) * 0.72 - (heights[at + columns] - heights[at - columns]) * 0.62) * 34;
    const colour = slope > 0 ? lit : shade;
    image.data[at * 4] = colour[0];
    image.data[at * 4 + 1] = colour[1];
    image.data[at * 4 + 2] = colour[2];
    image.data[at * 4 + 3] = Math.min(255, Math.abs(slope) * force);
  }
  smallPen.putImageData(image, 0, 0);
  pen.imageSmoothingQuality = "high";
  pen.drawImage(small, 0, 0, columns * CELL, rows * CELL);
}

/** Every contour line, one short stroke for each cell that it crosses. Every fifth line is a strong one.
    ponytail: a cell that a line crosses twice gets one stroke only. It is decoration, and nobody can see it. */
function traceLines({ columns, rows, heights }) {
  const [thin, strong] = [new Path2D(), new Path2D()];
  for (let row = 0; row < rows - 1; row += 1) {
    for (let column = 0; column < columns - 1; column += 1) {
      const at = row * columns + column;
      const [a, b, c, d] = [heights[at], heights[at + 1], heights[at + columns + 1], heights[at + columns]];
      const last = Math.floor((Math.max(a, b, c, d) - FIRST_LINE) / LINE_STEP);
      for (let line = Math.max(0, Math.ceil((Math.min(a, b, c, d) - FIRST_LINE) / LINE_STEP)); line <= last; line += 1) {
        crossCell(line % 5 ? thin : strong, column, row, FIRST_LINE + line * LINE_STEP, a, b, c, d);
      }
    }
  }
  return { thin, strong };
}

/** The stroke of one line through one cell. a, b, c, d: the heights of its corners, clockwise from the top left. */
function crossCell(path, column, row, level, a, b, c, d) {
  const ends = [];
  if ((a > level) !== (b > level)) ends.push(column + (level - a) / (b - a), row);
  if ((b > level) !== (c > level)) ends.push(column + 1, row + (level - b) / (c - b));
  if ((c > level) !== (d > level)) ends.push(column + (level - d) / (c - d), row + 1);
  if ((d > level) !== (a > level)) ends.push(column, row + (level - a) / (d - a));
  if (ends.length < 4) return;
  path.moveTo(ends[0] * CELL, ends[1] * CELL);
  path.lineTo(ends[2] * CELL, ends[3] * CELL);
}

export function drawLand(canvas) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return; // not shown, for example with more contrast
  // As many points as the screen has, up to two for one pixel of the page, also when base.css makes the page larger.
  const sharp = clamp((devicePixelRatio || 1) * (canvas.getBoundingClientRect().width / width || 1), 1, 2);
  const style = getComputedStyle(canvas);
  const numbers = (name) => style.getPropertyValue(name).trim().split(/\s+/).map(Number);
  const [force] = numbers("--contour-force");
  const land = landOf(width, height);
  canvas.width = width * sharp;
  canvas.height = height * sharp;
  const pen = canvas.getContext("2d");
  pen.scale(sharp, sharp);
  pen.translate(-CELL, -CELL); // the outermost points have no slope, so they stand outside the canvas
  drawSlopes(pen, land, numbers("--relief-hi"), numbers("--relief-lo"), numbers("--relief-force")[0]);
  const { thin, strong } = traceLines(land);
  pen.strokeStyle = style.getPropertyValue("--contour").trim();
  pen.lineWidth = 0.7;
  pen.globalAlpha = 0.13 * force;
  pen.stroke(thin);
  pen.lineWidth = 1.1;
  pen.globalAlpha = 0.3 * force;
  pen.stroke(strong);
}
