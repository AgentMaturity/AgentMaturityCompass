/** "What commands reached": which sites, how often, what AMC stopped, and whether the rows still say what AMC wrote. */
import Database from "better-sqlite3";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { handleFenceRoute } from "../src/api/fenceRouter.js";
import type { OwnerRouteContext } from "../src/api/ownerRoute.js";
import { appendOpsAuditEvent } from "../src/ops/audit.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { NoSuchChat, reachedList } from "../src/sandbox/egress/reachedList.js";
import { SessionService } from "../src/session/sessionService.js";
import { sha256Hex } from "../src/utils/hash.js";
import { commandFolder } from "./helpers/commandFolder.js";
import { callRoute } from "./helpers/routeCall.js";

const at = commandFolder({ asPerson: false }), DAY = 86_400_000;
beforeEach(() => { for (const name of ["AMC_SESSION_STORE", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined); });

type Row = Record<string, unknown>;
/** A chat whose signed record holds these rows. */
function chat(sessionId: string, rows: readonly Row[]): void {
  const s = new SessionService(at().project, openSessionEventStore(at().project, "sqlite"));
  s.open({ sessionId, agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
  s.startTurn({ trigger: "user" }); s.startStep();
  for (const meta of rows) s.recordProjectedEvidence({ eventType: "audit", payload: "", meta });
  s.endStep({ stopReason: "end_turn", usage: null }); s.endTurn({ reason: "complete" }); s.sealTurn();
  s.disposeWithoutClosing();
}
const went = (host: string, decision: "allow" | "deny", more: Row = {}): Row => ({ auditType: "NATIVE_SHELL_EGRESS", host, port: 443, decision, reason: "x", ...more });
const ran = (allowHosts: string[], network = "proxy-allowlist"): Row => ({ auditType: "NATIVE_SHELL_CONFINEMENT", confined: true, enforcement: { network, allowHosts } });

describe("the list", () => {
  test("a site that was reached, one that was stopped twice, a web tool, a command of a person, and each change of the allowed sites", () => {
    chat("reached-chat-1", [ran([]), went("registry.npmjs.org", "deny"), went("registry.npmjs.org", "deny"), ran(["registry.npmjs.org"]),
      went("registry.npmjs.org", "allow"), went("registry.npmjs.org", "allow", { reason: "connected" }), ran(["registry.npmjs.org"]), went("evil.example", "deny"),
      { ...went("docs.example", "allow"), auditType: "NATIVE_WEB_EGRESS" }]);
    appendOpsAuditEvent({ workspace: at().project, auditType: "NATIVE_SHELL_EGRESS", payload: { personCommand: "1", person: null, host: "own.example", port: 80, decision: "allow", reason: "x" } });
    const list = reachedList(at().project);
    expect(list.sentence).toBe("Commands and web tools reached 3 web sites in the last 7 days. AMC stopped 3 tries.");
    expect(list.checked).toBe(true);
    expect(list.sites.map(({ site, port, by, letThrough, stopped }) => [site, port, by, letThrough, stopped]).sort()).toEqual([["docs.example", 443, "web-tool", 1, 0], ["evil.example", 443, "command", 0, 1],
      ["own.example", 80, "person", 1, 0], ["registry.npmjs.org", 443, "command", 1, 2]]);
    expect(list.allowed.map(one => one.sites)).toEqual([[], ["registry.npmjs.org"]]);
    expect(list.gaps).toEqual([]);
    // One chat has its own list, however old it is. The command of the person belongs to no chat.
    expect(reachedList(at().project, { sessionId: "reached-chat-1", now: Date.now() + 30 * DAY })).toMatchObject({ sentence: "Commands and web tools reached 2 web sites in this chat. AMC stopped 3 tries.", sites: { length: 3 } });
    expect(reachedList(at().project, { now: Date.now() + 8 * DAY })).toMatchObject({ checked: true, sites: [], sentence: "Commands and web tools reached no web site in the last 7 days." });
    expect(() => reachedList(at().project, { sessionId: "another-chat-1" })).toThrow(NoSuchChat);
  }, 60_000);

  test("it says what it cannot know, and a name of a site that carries a key does not show the key", () => {
    const key = `AKIA${"QWERTYUIOPASDFGH"}`;
    chat("reached-chat-2", [ran([], "denied"), { auditType: "NATIVE_SHELL_CONFINEMENT", confined: false, optInSource: "flag" }, went(`${key}.example`, "deny")]);
    const list = reachedList(at().project);
    expect(list.sentence).toBe("AMC saw no web site in the last 7 days. AMC stopped one try.");
    expect(list.gaps).toEqual(["One command ran outside AMC's own fence. AMC does not know what it reached.", "One command had no network at all, so AMC did not see what it wanted to reach."]);
    expect(JSON.stringify(list)).not.toContain(key);
  }, 60_000);

  test.each([["changed", "UPDATE evidence_events SET meta_json = replace(meta_json, 'evil.example', 'good.example') WHERE meta_json LIKE '%evil.example%'"],
    ["missing", "DELETE FROM evidence_events WHERE meta_json LIKE '%evil.example%'"]])("a %s row is said out loud, and the rest is still shown", (_, sql) => {
    chat("reached-chat-3", [went("evil.example", "allow"), went("other.example", "allow")]);
    expect(reachedList(at().project).checked).toBe(true);
    const db = new Database(join(at().project, ".amc", "evidence.sqlite"));
    try { for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]) db.exec(`DROP TRIGGER "${name}"`); expect(db.prepare(sql).run().changes).toBe(1); } finally { db.close(); }
    for (const sessionId of [undefined, "reached-chat-3"]) {
      const list = reachedList(at().project, { sessionId });
      expect([list.checked, list.sentence]).toEqual([false, "Somebody changed these rows, or some are missing. Do not rely on this list."]);
      expect(list.sites.map(one => one.site)).toContain("other.example");
    }
  }, 60_000);
});

test("the page and one chat get the same numbers from the route, and a number that is no chat is refused", async () => {
  chat("reached-chat-4", [went("registry.npmjs.org", "allow")]);
  const context = { workspace: at().project } as OwnerRouteContext;
  const ask = (path: string) => callRoute((pathname, verb, req, res) => handleFenceRoute(pathname, verb, req, res, context), at().project, "GET", path);
  const now = await ask("/api/v1/fence/reached"), one = await ask("/api/v1/fence/reached?session=reached-chat-4");
  expect(now.json).toMatchObject({ data: JSON.parse(JSON.stringify(reachedList(at().project))) as object });
  expect(one.json).toMatchObject({ data: { sentence: "Commands and web tools reached one web site in this chat." } });
  expect([(await ask("/api/v1/fence/reached?session=nobody-here-1")).status, (await ask("/api/v1/fence/reached?session=..%2Fx")).status]).toEqual([404, 400]);
}, 60_000);

test("the last answer names the closed site and the rule for its group", async () => {
  const { renderNativeInteractiveToolResults } = await import("../src/setup/nativeInteractiveResults.js");
  const { startingToolsConfig, fencedCommandTool } = await import("../src/setup/startingRules.js");
  const { initToolsConfig } = await import("../src/toolhub/toolhubValidators.js");
  const { tools } = startingToolsConfig();
  initToolsConfig(at().project, { tools: { ...tools, allowedTools: [...tools.allowedTools, fencedCommandTool()] } });
  chat("asked-for-npm", [ran([]), went("registry.npmjs.org", "deny"), went("registry.npmjs.org", "deny")]);
  const lines = renderNativeInteractiveToolResults(at().project, "asked-for-npm").join("\n");
  expect(lines).toContain("A command could not reach registry.npmjs.org.");
  expect(lines).toContain("To let commands reach it, an owner types: /rules reach npm");
});
