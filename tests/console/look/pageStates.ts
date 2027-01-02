import { existsSync } from "node:fs";
import { expect } from "vitest";

export function states(): Record<string, unknown>[] {
  const me = { userId: "one", username: "A", roles: ["OWNER"] };
  const row = { agentId: "agent0", agentName: "Notes", registered: true, hooks: [], freeze: { active: false, incidentIds: [] }, lastSeenTs: null };
  const base = { me, id: "agent0", now: 10000, config: row, freeze: row.freeze,
    inventory: { agents: [row], unregistered: [], lastSeenKnown: true }, options: { workspace: { readOnly: false } },
    kill: { active: false, kills: [], unverifiable: 0 }, projects: { projects: [] }, inbox: { items: [] }, assessment: { state: "empty" } };
  const agents = Array.from({ length: 100 }, (_, i) => ({ ...row, agentId: "agent" + i, agentName: "<b>" + "أ".repeat(1000) + "😀" }));
  return [base, { ...base, loading: true }, { ...base, inventory: { ...base.inventory, agents } }, { ...base, signedOut: true },
    { ...base, me: { ...me, roles: ["VIEWER"] } }, { ...base, offline: true }, { ...base, inventory: null },
    { ...base, kill: { active: true, kills: [{ scope: { kind: "workspace" } }] } },
    { ...base, projects: null, projectsError: "A4_PREVIEW_DISABLED" }, { ...base, inventory: { ...base.inventory, agents: [] } }];
}

export function checkPage(markup: string, acts: object): void {
  expect(markup.match(/<h1\b/g)).toHaveLength(1);
  expect(markup.match(/class="btn go/g)?.length ?? 0).toBeLessThanOrEqual(1);
  expect(markup).not.toMatch(/undefined|null|NaN|\[object|<h\d[^>]*>\s*<\/h|<b>أ|href="\//);
  const ids = [...markup.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  expect(new Set(ids).size).toBe(ids.length);
  for (const [, act] of markup.matchAll(/data-act="(?!amc-)([^"]+)"/g)) expect(acts).toHaveProperty(act!);
  for (const [, link] of markup.matchAll(/href="\.\/([\w-]+)/g)) expect(existsSync(`src/console/pages/${link}.html`), link).toBe(true);
  for (const [field] of markup.matchAll(/<(?:input|select|textarea)\b[^>]+>/g)) {
    expect(field).toContain('id="');
    expect(field).toMatch(/name=|aria-label=/);
  }
}
