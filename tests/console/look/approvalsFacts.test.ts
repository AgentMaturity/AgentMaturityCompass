import { expect, test } from "vitest";
import { previewOf, queue, rowFacts, outcome, when } from "../../../src/console/assets/approvals/facts.js";

const now = new Date(2026, 11, 23, 10).getTime();
const me = { username: "<b>", userId: "u", roles: ["OWNER"] };
const sources = { approvals: "ok", projects: "ok", memory: "ok", evidence: "ok" };
const call = { id: "c", kind: "call", agentId: "a", agentName: "<b>", you: "decide", askedBy: { you: false },
  createdTs: now, expiresTs: now + 720000, required: 2, received: 1, decided: [], canDecide: ["Lena"] };
const waiting = { sources, items: [call], person: me, problems: [], evaluatedAt: new Date(now).toISOString() };
const state = { waiting, me, now, tab: "you" };

test("only open personal decisions count, soonest first", () => {
  const early = { ...call, id: "first", expiresTs: now + 1 };
  const q = queue({ ...state, waiting: { ...waiting, items: [call, early, { ...call, stopped: true },
    { ...call, expiresTs: now }, ...["only_no", "decided", "terminal", "blocked", "no_role", "unknown"].map(you => ({ ...call, you }))] } });
  expect(q.title).toBe("Two things need you.");
  expect(q.mine.map((r: {id:string}) => r.id)).toEqual(["first", "c"]);
  expect(q.rest).toHaveLength(8);
  expect(queue(state).title).toBe("One thing needs you.");
  expect(queue({ ...state, tab: "asked" }).title).toBe("You wait for one answer.");
  expect(queue({ ...state, tab: "decided" }).title).toBe("What you decided.");
});

test("unknown sources and unknown identities cannot give an all-clear", () => {
  for (const broken of [{ ...waiting, sources: { ...sources, memory: "partly" } }, { ...waiting, person: null }]) {
    const result = queue({ ...state, waiting: { ...broken, items: [] } });
    expect(result.title).toBe("What AMC could read.");
    expect(result.notes.length).toBeGreaterThan(0);
  }
  expect(queue({ ...state, kill: { active: true, kills: [{ scope: {kind:"workspace"} }] } }).title).toBe("Agents are stopped.");
  expect(queue({ ...state, waiting: { ...waiting, items: [] } }).title).toBe("Nothing waits for you.");
});
test("uses server time, known names and the server's account of an action", () => {
  expect(rowFacts(call, now)).toMatchObject({ title: "<b> wants to use a tool", left: "12 minutes left" });
  expect(String(rowFacts(call, now).people)).toBe("One more person must say yes. <bdi>Lena</bdi> can decide.");
  expect(when(now, now)).toBe("10:00 today");
  expect(when(now - 86400000, now)).toContain("22 Dec");
  expect(when(now + 86400000, now)).toContain("24 Dec");
  expect(when(0, now)).toBe("time unknown");
  expect(outcome({})).toBe("AMC cannot say yet what happens after a yes.");
  expect(outcome({ afterYes: "runs", happened: "ran", sentence: "It ran." })).toBe("It ran.");
  expect(outcome({ afterYes: "simulated" })).toMatch(/only simulates/);
  expect(outcome({ afterYes: "next_step" })).toMatch(/Another step/);
  expect(outcome({ afterYes: "refused" })).toMatch(/refuse/);
});

test("the active list counts eligible starters and reports exactly who can still decide", () => {
  const own = { ...call, status: "PENDING", required: 1, received: 0, askedBy: { you: true }, canDecide: [me.username] };
  const needsTwo = { ...own, required: 2, canDecide: ["Lena"] };
  const result = queue({ ...state, waiting: { ...waiting, items: [own, needsTwo,
    { ...own, canDecide: [] }, { ...own, status: "unavailable" }] } });
  expect(result.mine).toHaveLength(1);
  expect(String(result.mine[0]?.people)).toContain("You can decide.");
  const names = queue({ ...state, waiting: { ...waiting, items: [{ ...call, canDecide: ["<A>", me.username, "Ben"] }] } });
  expect(String(names.all[0]?.people)).toContain("You, <bdi>&lt;A&gt;</bdi> and <bdi>Ben</bdi> can decide.");
  expect(String(result.rest[0]?.people)).toContain("Too few people");
  expect(result.rest.at(-1)?.left).toBe("Unavailable.");
  expect(String(rowFacts({ ...needsTwo, canDecide: 2 }, now).people)).toContain("Two people can decide.");
  expect(String(rowFacts({ ...needsTwo, canDecide: 0 }, now).people)).toContain("Nobody");
  expect(String(rowFacts({ ...needsTwo, canDecide: undefined }, now).people)).not.toContain("Too few people");
});

test("the card of a file change starts with the file and its words", () => {
  expect(previewOf(["New file: note.txt", "--- a/note.txt", "+++ b/note.txt", "@@ -0,0 +1 @@", "+Open at nine."])).toBe("New file: note.txt\n+Open at nine.");
  expect(previewOf(["Command: ls", "--- a", "@@ x"])).toBe("Command: ls\n--- a\n@@ x");
});

test("a role limit is a small note, a failed read still changes the heading", () => {
  const limited = { ...sources, evidence: "not_allowed" };
  const result = (memory: string) => queue({ ...state, waiting: { ...waiting, items: [], sources: { ...limited, memory } } });
  expect(result("ok")).toMatchObject({ title: "Nothing waits for you.", notes: [], limits: ["Your role cannot see requests for evidence."] });
  expect(result("partly").title).toBe("What AMC could read.");
});

test.each([["fs.write", "save a file"], ["bash", "run a command"], ["web_fetch", "read a page of the web"],
  ["send_message", "send a message"], ["foo_tool", "use foo_tool"]])("names the action of %s", (toolName, action) => {
  expect(rowFacts({ ...call, toolName }, now).title).toBe("<b> wants to " + action);
});

test.each([
  ["direction", "PENDING", "./a4Project?project=p%261&stage=assemble"],
  ["completion", "PENDING", "./a4Project?project=p%261&stage=assemble"],
  ["direction", "DENIED", "./approvals?project=p%261&gate=g%2F1"],
  ["policy", "PENDING", "./approvals?project=p%261&gate=g%2F1"]
])("Approvals links the %s request in state %s to its review", (gate, status, to) => {
  const item = { ...call, id: "g/1", kind: "gate", gate, status, projectId: "p&1", stage: "assemble" };
  expect(rowFacts(item, now).to).toBe(to);
});
