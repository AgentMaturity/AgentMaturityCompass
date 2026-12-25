#!/usr/bin/env node
// Takes the pictures of the app in README.md and on the first page of the website (website/img/<name>.webp in the light look, <name>-dark.webp in the dark one)
// from a running AMC, so that they can be renewed whenever a page changes.
//
// Use a new workspace with one owner and made-up people only, in an empty folder with its own HOME. The AI is a stand-in on this
// computer, for example a small server that speaks like LM Studio on port 1234 and gives written answers. No AI company is asked.
//   amc account
//   npx playwright open --save-storage=<file> http://127.0.0.1:3212/console/     (sign in, then close the window)
// then run, from the repository root:
//   npm run capture:site-shots -- --base http://127.0.0.1:3212 --state <file> [--chat <id>] [--asks <id>] [--only leaves,chat] [--out website/img]
// --chat names a chat with an answer, --asks one with a folder that waits for a yes. The id stands in the address after ?chat=.
// The file holds a sign-in. Keep it out of the repository and delete it afterwards. Look at the pictures before you commit them.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

const PICTURES = [
  ["console-home", "home"],
  ["a4-approval", "chat?agent=default&sample=1"],
  ["a4-start", "a4?new=1"],
  ["a4-project", "agent-rules?agent=default"],
  ["evidence", "evidence"],
  ["leaves", "leaves"]
];
const WIDTH = 1600; // the encoded width: sharp on the first page of the website, and light to load

const { values } = parseArgs({
  options: { base: { type: "string" }, state: { type: "string" }, chat: { type: "string" }, asks: { type: "string" }, only: { type: "string" },
    out: { type: "string", default: "website/img" } }
});
for (const name of ["chat", "asks"]) if (values[name]) PICTURES.push([name === "chat" ? "chat" : "chat-asks", `chat?chat=${encodeURIComponent(values[name])}`]);
const pictures = PICTURES.filter(([name]) => !values.only || values.only.split(",").includes(name));
if (!values.base || !values.state) {
  console.error("Usage: node scripts/brand/capture-site-shots.mjs --base <address of AMC> --state <file> [--chat <id>] [--asks <id>] [--only <names>] [--out website/img]");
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
    viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(String(error)));
  for (const [name, path] of pictures) {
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
