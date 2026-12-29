/// <reference types="node" />
import { expect, test } from "vitest";
import { existsSync } from "node:fs";
import { view } from "../../../src/console/assets/login/view.js";
import { acts } from "../../../src/console/assets/login/actions.js";

const username = "<b>أ" + "x".repeat(1000);
const me = { username, roles: ["VIEWER"] };
const codes = Array.from({ length: 8 }, (_, i) => String(i));
const render = (step: string, extra = {}) => String(view({ step, me, prompt: { username }, codes, ...extra }));
test.each(["loading", "password", "command", "first", "created", "creating", "desktop-restart", "signed", "computer",
  "link", "code", "recovery", "enroll", "backup", "linkDone", "offline", "limited", "unavailable"])("%s is a single accessible screen", step => {
  const content = render(step);
  expect(content.match(/<h1\b/g)).toHaveLength(1);
  expect(content.match(/class="btn go/g)?.length ?? 0).toBe(step === "loading" ? 0 : 1);
  expect(content).not.toMatch(/<h\d[^>]*>\s*<\/h|undefined|null|NaN|\[object|<b>أ/);
  for (const [, act] of content.matchAll(/data-act="([^"]+)"/g)) expect(acts).toHaveProperty(act!);
  for (const [, link] of content.matchAll(/href="\.\/([\w-]+)/g)) expect(existsSync("src/console/pages/" + link + ".html")).toBe(true);
  for (const [input] of content.matchAll(/<input\b[^>]*>/g)) {
    const id = input.match(/id="([^"]+)"/)?.[1];
    expect(id).toBeTruthy();
    expect(input).toContain('name="');
    if (!input.includes('type="hidden"')) expect(content).toContain('for="' + id + '"');
  }
});
test("names, recovery codes and commands are text, and setup data appears only at its own step", () => {
  expect(render("signed")).toContain("&lt;b&gt;");
  expect(render("signed")).toContain("view only");
  expect(render("first", { owner: true })).toMatch(/<input id="firstOwnerCode"[^>]*type="hidden"/);
  expect(render("first")).toMatch(/<input id="firstOwnerCode"[^>]*type="password"/);
  expect(render("command")).toContain("amc account");
  expect(render("password")).toContain("--spare-code");
  expect(render("password", { host: true })).toContain("amc host membership grant");
  expect(render("password", { host: true })).not.toContain("--spare-code");
  expect(render("password", { demo: true })).not.toContain("amc user");
  expect(render("enroll")).not.toContain("ownerBackup");
  expect(render("recovery")).toContain("signs out");
  expect(render("backup")).toContain("disabled");
  expect(render("backup").match(/<code>/g)).toHaveLength(8);
  expect(render("linkDone")).toContain("Type amc up.");
  expect(render("offline", { mac: true })).toContain("Open the app again.");
});
test("a company signs in without the ways of one computer, and gets its workspaces as text with a link each", () => {
  const form = render("password", { host: true, team: true });
  expect(form).toContain("Use the account your team gave you");
  expect(form).not.toMatch(/pairCode|adminToken|amc studio lan/);
  const row = (extra = {}) => ({ workspaceId: "ws/1", name: "<img src=x>", status: "ACTIVE", roles: ["OWNER", "VIEWER"], readiness: { ready: true }, ...extra });
  const list = render("workspaces", { workspaces: [row(), row({ workspaceId: "ws-2", readiness: { ready: false } }), row({ workspaceId: "ws-3", status: "SUSPENDED" })] });
  expect(list).not.toContain("<img");
  expect([...list.matchAll(/href="([^"]+)"/g)].map(([, to]) => to)).toEqual(["/host/api/workspaces/ws%2F1/open", "/host/api/workspaces/ws-2/open"]);
  expect(list).toContain("Owner, Viewer · <bdi data-named>ws/1</bdi>");
  expect(list.match(/<strong dir="auto" data-named>/g)).toHaveLength(3);
  expect(list.match(/AMC found a problem here/g)).toHaveLength(1);
  expect(list).toContain("Paused");
  expect(render("workspaces", { workspaces: [] })).toContain("Ask your administrator to give you access");
});

test("one disclosure holds the pairing code for the password form", () => {
  const html = render("password");
  expect(html.match(/More ways to sign in/g)).toHaveLength(1);
  expect(html).toMatch(/id="moreWays"[^]*name="pairingCode" form="loginForm"/);
});
