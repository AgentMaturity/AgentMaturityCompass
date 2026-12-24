#!/usr/bin/env node
// Takes the pictures of the app in README.md (website/img/<name>.webp in the light look, <name>-dark.webp in the dark one)
// from a running AMC, so that they can be renewed whenever a page changes.
//
// Use a new workspace with one owner and made-up data only, in an empty folder with its own HOME:
//   amc account
//   npx playwright open --save-storage=<file> http://127.0.0.1:3212/console/     (sign in, then close the window)
// then run, from the repository root:
//   npm run capture:site-shots -- --base http://127.0.0.1:3212 --state <file> [--out website/img]
// The file holds a sign-in. Keep it out of the repository and delete it afterwards. Look at the pictures before you commit them.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

const PICTURES = [
  ["console-home", "home"],
  ["a4-approval", "chat?agent=default&sample=1"],
  ["a4-start", "a4?new=1"],
  ["a4-project", "agent-rules?agent=default"]
];
const WIDTH = 1200; // the encoded width: sharp at the size README.md shows them, and light to load

const { values } = parseArgs({
  options: { base: { type: "string" }, state: { type: "string" }, out: { type: "string", default: "website/img" } }
});
if (!values.base || !values.state) {
  console.error("Usage: node scripts/brand/capture-site-shots.mjs --base <address of AMC> --state <file> [--out website/img]");
  process.exit(2);
}
const base = values.base.replace(/\/+$/, ""), out = resolve(values.out);
mkdirSync(out, { recursive: true });
const { chromium } = createRequire(`${process.cwd()}/`)("playwright");
const browser = await chromium.launch();
const errors = [];

/** Encodes a PNG as WebP in the browser itself, so no image library is needed. */
async function saveWebp(context, png, name) {
  const encoder = await context.newPage();
  const { dataUrl, size } = await encoder.evaluate(async ({ src, width }) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = Math.round((image.height * width) / image.width);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { dataUrl: canvas.toDataURL("image/webp", 0.86), size: `${canvas.width}x${canvas.height}` };
  }, { src: `data:image/png;base64,${png.toString("base64")}`, width: WIDTH });
  await encoder.close();
  const bytes = Buffer.from(dataUrl.split(",")[1], "base64");
  writeFileSync(`${out}/${name}`, bytes);
  console.log(`${name}: ${size}, ${Math.round(bytes.length / 1024)} KB`);
}

for (const colorScheme of ["light", "dark"]) {
  const context = await browser.newContext({ storageState: values.state, colorScheme, reducedMotion: "reduce",
    viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(String(error)));
  for (const [name, path] of PICTURES) {
    await page.goto(`${base}/console/${path}`);
    if (page.url().includes("/login")) throw new Error("The saved sign-in has ended. Sign in again and save it.");
    await page.waitForTimeout(3000); // a page keeps one connection open, so it never becomes quiet
    await saveWebp(context, await page.screenshot(), `${name}${colorScheme === "dark" ? "-dark" : ""}.webp`);
  }
  await context.close();
}
await browser.close();
if (errors.length) {
  console.error(`The pages reported errors:\n${errors.join("\n")}`);
  process.exitCode = 1;
}
