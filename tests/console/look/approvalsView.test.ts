import { existsSync } from "node:fs";
import { expect, test } from "vitest";
import { pageOptions } from "../../../src/console/assets/approvals/page.js";
import { listView } from "../../../src/console/assets/approvals/list.js";

const me = { userId: "u", username: "Person", roles: ["OWNER"] };
const now = Date.now();
const base = { me, now, tab: "you" };
const row = { id: "a", agentName: "<b>" + "a".repeat(1000), agentId: "agent", kind: "call", you: "decide",
  required: 2, received: 0, createdTs: now, expiresTs: now + 60000, decided: [] };
const waiting = { items: [row], person: me, problems: [], sources: { approvals: "ok", projects: "ok", evidence: "ok", memory: "ok" } };

test("the queue links to a full review and never offers an inline decision", () => {
  const acts = new Set([...Object.keys(pageOptions({}).acts), "amc-copy"]);
  for (const state of [{}, { error: "AMC is not running." }, { signedOut: true }, { waiting }, { waiting, tab: "asked" },
    { waiting, tab: "decided" }, { waiting, me: { ...me, roles: ["VIEWER"] } }, { waiting, kill: { active: true, kills: [] } },
    { waiting: { ...waiting, sources: { ...waiting.sources, memory: "partly" } } },
    { waiting: { ...waiting, items: [] } }, { waiting: { ...waiting, items: Array.from({ length: 100 }, (_, i) => ({ ...row, id: String(i) })) } }]) {
    const output = String(listView({ ...base, ...state }));
    expect(output.match(/<h1\b/g)).toHaveLength(1);
    expect(output).not.toMatch(/undefined|null|NaN|\[object|<b>|data-approve|data-sim|<h\d><\/h/);
    expect(output.match(/class="btn go/g)?.length ?? 0).toBeLessThanOrEqual(1);
    for (const [, path] of output.matchAll(/href="\.\/([\w-]+)/g)) expect(existsSync("src/console/pages/" + path + ".html")).toBe(true);
    for (const [, act] of output.matchAll(/data-act="([^"]+)"/g)) expect(acts.has(act!)).toBe(true);
    for (const [input] of output.matchAll(/<(?:input|select)\b[^>]*>/g)) expect(input).toMatch(/id=".+".*name=".+"/);
  }
  expect(String(listView({ ...base, waiting }))).toContain("&lt;b&gt;");
});

test("demo shows the sample request without offering a decision", () => {
  const page = String(listView({ me: { userId: "local-demo" } }));
  expect(page).toContain("May I save this note?");
  expect(page).toContain("See an agent ask");
  expect(page).toContain('href="./native-tasks?agent=default&amp;sample=1"');
  expect(page.match(/<h1\b/g)).toHaveLength(1);
  expect(page.match(/class="btn go/g)).toHaveLength(1);
  expect(page).not.toMatch(/Sign in|Made-up data|data-act="decide/);
});

test("one thousand requests are rendered in bounded groups, including the Pro table", () => {
  const items = Array.from({ length: 1000 }, (_, i) => ({ ...row, id: "id_" + i, agentName: "Agent " + i,
    expiresTs: now + (1000 - i) * 60000 }));
  const seen: string[] = [];
  for (let group = 0; group < 20; group++) {
    const output = String(listView({ ...base, waiting: { ...waiting, items }, group }));
    const ids = Array.from(output.matchAll(/data-appr="([^"]+)"/g), m => m[1]!);
    expect(ids).toHaveLength(50);
    expect(output.match(/<tr>/g)).toHaveLength(51);
    expect(output).toContain("1000 things need you.");
    expect(output.includes("Next group")).toBe(group < 19);
    expect(output.includes("Previous group")).toBe(group > 0);
    expect(output).not.toMatch(/data-approve|data-deny|data-sim/);
    seen.push(...ids);
  }
  expect(seen).toEqual(items.map(item => item.id).reverse());
  const last = String(listView({ ...base, waiting: { ...waiting, items: items.slice(0, 51) }, group: 19 }));
  expect(last).toContain("51–51 of 51");
  const mixed = String(listView({ ...base, waiting: { ...waiting, items: items.map((item, i) =>
    i < 975 ? { ...item, you: "only_no" } : item) } }));
  expect(mixed.match(/data-appr=/g)).toHaveLength(50);
  expect(mixed).toContain("Other requests");
});
