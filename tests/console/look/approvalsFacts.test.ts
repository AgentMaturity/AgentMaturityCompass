import { expect, test } from "vitest";
import { queue, rowFacts, outcome, when } from "../../../src/console/assets/approvals/facts.js";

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
  expect(rowFacts(call, now)).toMatchObject({ title: "<b> wants to use a tool", left: "12 minutes left", people: "One more person must say yes. Lena can decide." });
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
