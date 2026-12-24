import { existsSync, readFileSync } from "node:fs";
import { expect } from "vitest";

/** `green`: how many green buttons the page has. A page with a headline has one, unless its parts ask for nothing. */
export function checkView(markup: object, entry: string, actions: object, green = 1): string {
  const text = String(markup);
  expect(text.match(/<h1\b/g)).toHaveLength(1);
  expect(text.match(/class="btn go\b/g) ?? []).toHaveLength(text.includes('<h1 class="sr"') ? 0 : green);
  expect(text).not.toMatch(/undefined|null|NaN|\[object|<h\d[^>]*>\s*<\/h|<script|<img onerror/);
  const frame = readFileSync("src/console/assets/look/frame.js", "utf8");
  for (const [, key] of text.matchAll(/data-act="([^"]+)"/g))
    expect(key!.startsWith("amc-") ? frame.includes(`"${key}"`) : Object.hasOwn(actions, key!), key).toBe(true);
  for (const [field] of text.matchAll(/<(?:input|select|textarea)\b[^>]*>/g)) {
    expect(field).toMatch(/\bid="[^"]+"/);
    expect(field).toMatch(/\bname="[^"]+"/);
  }
  for (const [, path] of text.matchAll(/href="([^"]+)"/g)) {
    if (/^(?:https:\/\/|#[a-z]+$)/.test(path!)) continue; // #chat is a part of the same page
    expect(path).toMatch(/^\.\//);
    expect(existsSync(`src/console/pages/${path!.slice(2).split(/[?#]/)[0]!.replace(/\.html$/, "")}.html`), path).toBe(true);
  }
  expect(readFileSync(`src/console/pages/${entry}.html`, "utf8")).toContain(`data-page="${entry}"`);
  return text;
}
export const person = { username: "<b>Jo</b>", roles: ["OWNER"], userId: "one" };
export const states = [{}, { loading: true }, { stopped: true }, { offline: true }, { signedOut: true },
  { readOnly: true }, { me: { ...person, roles: ["VIEWER"] } }, { me: { ...person, username: "אב".repeat(500) } },
  { me: { ...person, userId: "local-demo", roles: ["VIEWER"] } }, { me: { ...person, userId: "bootstrap-admin" } }];
