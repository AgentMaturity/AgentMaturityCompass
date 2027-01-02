import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { describe, expect, test } from "vitest";
import { withMenu } from "../../../scripts/gen-console-menu.mjs";
import { serveConsolePath } from "../../../src/console/consoleServer.js";

/** What every page file has to keep, so that the old look and the new one can live beside each other. */
const PAGES = "src/console/pages";
const files = readdirSync(PAGES).filter((name) => name.endsWith(".html"));
const read = (name: string) => readFileSync(`${PAGES}/${name}`, "utf8");
const isNew = (markup: string) => markup.includes('data-look="new"');
const newPages = files.filter((name) => isNew(read(name)));
const sheets = (markup: string) => [...markup.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(([, href]) => href!);

const scriptOf = (markup: string) => /<script type="module" src="\.\/(assets\/[\w-]+)\.js"><\/script>/.exec(markup)?.[1];

/** Every file under a folder of src/console, as the page asks for it. */
function filesOf(folder: string): string[] {
  return readdirSync(`src/console/${folder}`, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesOf(`${folder}/${entry.name}`) : entry.name.endsWith(".d.ts") ? [] : [`${folder}/${entry.name}`]);
}

/** What a new page has for itself: its address, its script, and the parts in the folder with the name of the script. */
function ownFiles(name: string): string[] {
  const script = scriptOf(read(name))!;
  // The short score address redirects to the agent. The command list lives at score.html.
  return [name === "score.html" ? name : name.slice(0, -5), `${script}.js`, ...(existsSync(`src/console/${script}`) ? filesOf(script) : [])];
}

describe("a page is new or old, never both", () => {
  test("Chat is a page of the new look", () => {
    expect(newPages).toContain("chat.html");
  });

  test.each(newPages)("%s links only sheets of the new look, tokens first, and carries its own name", (name) => {
    const markup = read(name);
    expect(sheets(markup).slice(0, 4)).toEqual(["tokens", "base", "frame", "boxes"].map((sheet) => `./assets/look/${sheet}.css`));
    for (const sheet of sheets(markup)) expect(sheet).toMatch(/^\.\/assets\/look\/(?:parts\/)?[\w-]+\.css$/);
    expect(scriptOf(markup)).toBeDefined();
    expect(markup).toContain(`<body data-look="new" data-page="${name.slice(0, -5)}">`);
    expect(markup).toMatch(/<title>[^<]+ · AMC<\/title>/);
    // The theme is set before the first paint, and its script reads the colours of the sheets.
    expect(markup.indexOf('<script src="./assets/pageTransition.js"></script>')).toBeGreaterThan(markup.lastIndexOf('rel="stylesheet"'));
    expect(markup).not.toMatch(/<nav|<script(?![^>]*\bsrc=)|\son[a-z]+\s*=/i);
  });

  test("no old page takes a sheet or a script of the new look", () => {
    for (const name of files.filter((file) => !newPages.includes(file))) expect(read(name), name).not.toContain("assets/look/");
  });

  test("the static menu of every old page is the one that npm run gen:console-menu writes", () => {
    for (const name of files) expect(withMenu(read(name)) === read(name), name).toBe(true);
  });
});

describe("the files of the new look", () => {
  test("all of them work without the server, once a person has been here", () => {
    const worker = readFileSync("src/console/assets/sw.js", "utf8");
    const kept = [...worker.matchAll(/assetPath\("([^"]+)"\)/g)].map(([, path]) => path!);
    expect([...filesOf("assets/look"), ...newPages.flatMap(ownFiles)].filter((path) => !kept.includes(path))).toEqual([]);
    expect(kept.filter((path) => path.startsWith("assets/look/") && !existsSync(`src/console/${path}`))).toEqual([]);
  });

  test("the font for code is served as a font, byte for byte", () => {
    const sent: { type: string; bytes: Buffer } = { type: "", bytes: Buffer.alloc(0) };
    const response = { statusCode: 0, setHeader: (name: string, value: string) => { if (name === "content-type") sent.type = value; },
      end: (bytes: Buffer) => { sent.bytes = bytes; } };
    expect(serveConsolePath("/console/assets/look/fonts/jbmono-latin.woff2", response as unknown as ServerResponse)).toBe(true);
    expect([response.statusCode, sent.type]).toEqual([200, "font/woff2"]);
    expect(sent.bytes.equals(readFileSync("src/dashboard/archive/templates/fonts/jbmono-latin.woff2"))).toBe(true);
  });
});
