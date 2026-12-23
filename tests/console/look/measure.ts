import { inflateSync } from "node:zlib";
import type { Page } from "@playwright/test";

/** Contrast measured on the pixels of the window, because on glass no style sheet knows the colour behind a word. */
export interface Seen {
  readonly what: string;
  readonly ratio: number;
  /** Large words, icons and edges need 3 to 1, all other words 4.5 to 1. */
  readonly large: boolean;
}
type Colour = readonly [number, number, number];
interface Box { x: number; y: number; w: number; h: number }

/**
 * Every word and every icon that a person can see now. For words the worst 2 percent of the pixels are left aside: a
 * contour line may cross a letter. For an icon the middle counts: a number may stand in front of its corner.
 */
export async function words(page: Page): Promise<Seen[]> {
  const found = await page.evaluate(collectWords);
  const style = await page.addStyleTag({ content: "*, ::before, ::after, ::placeholder { color: transparent !important; caret-color: transparent !important; transition: none !important; }" });
  const behind = decode(await page.screenshot({ scale: "css" }));
  await style.evaluate((element) => { (element as HTMLElement).remove(); });
  return found.map(({ what, large, ink, box, aside }) => {
    const ratios: number[] = [];
    for (let y = Math.max(0, Math.floor(box.y)); y < Math.min(behind.height, box.y + box.h); y += 1) {
      for (let x = Math.max(0, Math.floor(box.x)); x < Math.min(behind.width, box.x + box.w); x += 2) ratios.push(contrast(ink, behind.at(x, y)));
    }
    ratios.sort((a, b) => a - b);
    return { what, large, ratio: round(ratios[Math.floor(ratios.length * aside)] ?? 21) };
  });
}

/** What shows where a control ends: its edge, or its own ground, against the pixels outside. In the middle of its top side. */
export async function edges(page: Page, selector: string): Promise<Seen[]> {
  const boxes = await page.locator(selector).evaluateAll((all) => all.filter((element) => element.checkVisibility()).map((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { what: element.getAttribute("aria-label") ?? element.textContent!.trim().split("\n")[0], box: { x, y, w: width, h: height } };
  }));
  const seen = decode(await page.screenshot({ scale: "css" }));
  return boxes.map(({ what, box }) => {
    const [x, top] = [Math.round(box.x + box.w / 2), Math.round(box.y)];
    const outside = seen.at(x, top - 3);
    return { what, large: true, ratio: round(Math.max(contrast(seen.at(x, top), outside), contrast(seen.at(x, top + 4), outside))) };
  });
}

const round = (ratio: number): number => Math.round(ratio * 100) / 100;

function contrast(a: Colour, b: Colour): number {
  const light = (colour: Colour): number => {
    const [red, green, blue] = colour.map((part) => (part <= 10.31475 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  };
  const [low, high] = [light(a), light(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}

/** Runs in the page: the words that nothing covers, with their colour and their place. */
function collectWords(): { what: string; large: boolean; ink: [number, number, number]; box: Box; aside: number }[] {
  const pen = document.createElement("canvas").getContext("2d")!;
  const inkOf = (colour: string): [number, number, number] => {
    pen.fillStyle = colour;
    pen.fillRect(0, 0, 1, 1);
    const [red, green, blue] = pen.getImageData(0, 0, 1, 1).data;
    return [red!, green!, blue!];
  };
  const found: ReturnType<typeof collectWords> = [];
  const add = (element: Element, what: string, { x, y, width: w, height: h }: DOMRect, colour: string, icon = false) => {
    if (w < 2 || h < 2 || x + w / 2 < 0 || y + h / 2 < 0 || x + w / 2 > innerWidth || y + h / 2 > innerHeight || element.closest(".sr")) return;
    if (!element.contains(document.elementFromPoint(x + w / 2, y + h / 2))) return; // covered, or cut off by a list that scrolls
    const { fontSize, fontWeight } = getComputedStyle(element);
    const size = Number.parseFloat(fontSize);
    found.push({ what: what.trim().slice(0, 40), large: icon || size >= 24 || (size >= 18.66 && Number(fontWeight) >= 700), ink: inkOf(colour), box: { x, y, w, h }, aside: icon ? 0.5 : 0.02 });
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement!;
    if (!node.textContent!.trim() || parent.closest("script, style, noscript") || !parent.checkVisibility()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) add(parent, node.textContent!, box, getComputedStyle(parent).color);
  }
  for (const icon of document.querySelectorAll("svg.ico")) {
    const holder = icon.parentElement!;
    if (icon.checkVisibility()) add(holder, `icon of ${holder.getAttribute("aria-label") ?? holder.textContent!.trim()}`, icon.getBoundingClientRect(), getComputedStyle(icon).color, true);
  }
  for (const field of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input[placeholder], textarea[placeholder]")) {
    const [box, style] = [field.getBoundingClientRect(), getComputedStyle(field)];
    const line = new DOMRect(box.x + Number.parseFloat(style.paddingLeft), box.y + Number.parseFloat(style.paddingTop), Math.min(160, box.width), Math.min(24, box.height));
    if (field.checkVisibility()) add(field, field.placeholder, line, field.value ? style.color : getComputedStyle(field, "::placeholder").color);
  }
  return found;
}

/** The pixels of a PNG as a browser writes it: 8 bits, with or without alpha, not interlaced. */
export function decode(png: Buffer): { width: number; height: number; at: (x: number, y: number) => Colour } {
  const [width, height, depth, kind, interlaced] = [png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25], png[28]];
  if (depth !== 8 || (kind !== 2 && kind !== 6) || interlaced) throw new Error(`This PNG has a form that is not read here: ${depth} bits, kind ${kind}`);
  const step = kind === 6 ? 4 : 3;
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) {
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const raw = inflateSync(Buffer.concat(parts));
  const row = width * step;
  const out = Buffer.alloc(row * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (row + 1)]!;
    for (let i = 0; i < row; i += 1) {
      const to = y * row + i;
      const left = i >= step ? out[to - step]! : 0;
      const above = y ? out[to - row]! : 0;
      const corner = y && i >= step ? out[to - row - step]! : 0;
      out[to] = raw[to + y + 1]! + guess(filter, left, above, corner);
    }
  }
  return { width, height, at: (x, y) => { const to = y * row + x * step; return [out[to]!, out[to + 1]!, out[to + 2]!]; } };
}

/** What a PNG line expects of a byte, from its neighbours. The file holds the difference only. */
function guess(filter: number, left: number, above: number, corner: number): number {
  if (filter === 0) return 0;
  if (filter === 1) return left;
  if (filter === 2) return above;
  if (filter === 3) return (left + above) >> 1;
  const [toLeft, toAbove, toCorner] = [Math.abs(above - corner), Math.abs(left - corner), Math.abs(left + above - 2 * corner)];
  if (toLeft <= toAbove && toLeft <= toCorner) return left;
  return toAbove <= toCorner ? above : corner;
}
