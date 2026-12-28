import { describe, expect, test } from "vitest";
import { day, cost, nextFor, records, deadline, request } from "../../../src/console/assets/home/facts.js";

const me = { username: "<b>", userId: "one", roles: ["OWNER"] };
const sources = { approvals: "ok", evidence: "ok", projects: "ok", memory: "ok" };
const item = { id: "a&b", agentId: "a", agentName: "<b>", kind: "call", toolName: "save", you: "decide", required: 2, received: 1 };
const waiting = { person: me, sources, items: [] };
const base = { me, waiting, kill: { active: false, kills: [], unverifiable: 0 }, projects: { projects: [] },
  inventory: { lastSeenKnown: true, agents: [{ agentId: "default", lastSeenTs: null }], unregistered: [] } };
describe("Home", () => {
  test("sign-in, setup records and practice leave the first day open", () => {
    const agent = { agentId: "default", lastSeenTs: 10, watchedRuns: 0 };
    const chat = { agentId: "default", provider: "ollama", turnEndReason: "complete" };
    const signedIn = { ...base, inventory: { ...base.inventory, agents: [agent] } };
    expect(day(signedIn).title).toBe("What do you need?");
    for (const change of [{ provider: "stub" }, { trial: {} }, { turnEndReason: "cancelled" }, { state: "failed" }]) {
      expect(day({ ...signedIn, tasks: { tasks: [{ ...chat, ...change }] } }).kind).toBe("first");
    }
    const setup = (standIn: boolean) => ({ activation: { integrity: { valid: true }, milestones: [
      { id: "observed_action", status: "COMPLETE", evidence: { source: "native_session", standIn } }
    ] } });
    expect(day({ ...signedIn, setup: setup(true) }).kind).toBe("first");
    for (const patch of [{ projects: { projects: [{ agentId: "notes" }] } }, { tasks: { tasks: [chat] } },
      { setup: setup(false) }, { inventory: { ...base.inventory, unregistered: [{ hooks: [{ state: "installed" }] }] } },
      { inventory: { ...base.inventory, agents: [{ ...agent, watchedRuns: 1 }] } }]) {
      expect(day({ ...signedIn, ...patch }).title).toBe("Nothing needs you.");
    }
    expect(day({ ...base, inventory: { ...base.inventory, lastSeenKnown: false } }).kind).not.toBe("first");
  });
});
test("an agent on its way says what it needs from the person who makes it, and from nobody else", () => {
  const maker = { ...me, username: "meera" }, project = { projectId: "p", agentId: "a", name: "Visit helper", stage: "adapt", step: "proposed",
    members: [{ authSource: "LOCAL_USER", username: "meera", roles: ["owner"] }, { authSource: "LOCAL_USER", username: "ines", roles: ["approver"] }] };
  const row = (change = {}) => ({ projectId: "p", step: "proposed", hold: false, blockers: [], gates: { direction: null, completion: null }, allowed: {}, ...change });
  const says = (change: object) => nextFor(row(change), project, maker);
  expect(says({})).toBe("Ask for approval");
  expect(says({ allowed: { requestGate: { reasonCodes: ["plan_unresolved"] } } })).toBe("Its rules need one more answer");
  expect(says({ step: "asked", blockers: [{ id: "ask_complete", reasonCodes: ["ANSWER_MISSING:audiences", "ANSWER_STALE:languages"] }] })).toBe("Answer 2 questions");
  expect(says({ step: "asked" })).toBe("See what AMC understood");
  expect(says({ step: "built", gates: { direction: { status: "CONSUMED" }, completion: null } })).toBe("Look at the work");
  expect(says({ step: "reviewed", gates: { direction: { status: "CONSUMED" }, completion: null } })).toBe("Ask for the sign-off");
  expect(says({ step: "reviewed", gates: { completion: { status: "QUORUM_MET" } } })).toBe("Finish Rules");
  expect(says({ gates: { direction: { status: "DENIED" }, completion: null } })).toBe("Read why somebody said no");
  expect(says({ gates: { direction: { status: "EXPIRED" }, completion: null } })).toBe("Ask again. Nobody answered in time");
  // Rules are signed off and only a server could go on: the agent works here, and nobody is sent to questions that lead nowhere.
  const questions = { step: "asked", blockers: [{ id: "ask_complete", reasonCodes: ["ANSWER_MISSING:target"] }] };
  expect(says(questions)).toBe("Answer 1 question");
  expect(says({ ...questions, worksHere: true })).toBe("");
  // Others decide, the AI works, the project rests, or this person does not make it: nothing to do here.
  for (const change of [{ gates: { direction: { status: "PENDING" }, completion: null } }, { step: "direction_approved" }, { hold: true }]) expect(says(change)).toBe("");
  for (const person of [{ username: "ines" }, { username: "omar" }, undefined]) expect(nextFor(row(), project, person)).toBe("");
  expect(nextFor(undefined, project, maker)).toBe("");

  const home = { ...base, me: maker, waiting: { ...waiting, person: maker }, page: "home", projects: { projects: [project] }, inbox: { items: [row()] } };
  expect(day(home)).toMatchObject({ kind: "quiet", title: "One agent waits for you.",
    steps: [{ name: "Visit helper", text: "Ask for approval", to: "./a4Project?project=p&stage=adapt" }] });
  expect(day({ ...home, me: { ...maker, username: "ines" }, waiting: { ...waiting, person: { username: "ines" } } }).title).toBe("Nothing needs you.");
});
test("count only personal decisions and keep blocked and uncertain requests separate", () => {
  const items = [item, { ...item, stopped: true }, ...["unknown", "decided", "terminal", "only_no", "no_role"].map(you => ({ ...item, you }))];
  const busy = day({ ...base, waiting: { ...waiting, items } });
  expect(busy.title).toBe("One thing needs you.");
  expect(busy.notes.join(" ")).toMatch(/1 request.*cannot tell.*1 request.*terminal/);
  expect(day({ ...base, waiting: { ...waiting, items: [item, item] } }).title).toBe("Two things need you.");
  expect(day({ ...base, waiting: { ...waiting, items, person: null } }).title).toBe("7 requests are open.");
  expect(day({ ...base, waiting: { ...waiting, sources: { ...sources, projects: "partly" } } }).notes).toContain("AMC could not check all the plans.");
  expect(day({ ...base, waiting: null }).kind).toBe("partial");
  expect(day({ ...base, kill: { active: true, kills: [{ scope: { kind: "provider" } }], unverifiable: 0 } }).kind).not.toBe("stop");
  expect(day({ ...base, kill: { unverifiable: 1 } }).kind).toBe("stop");
});
test("prices, missing prices, records, deadlines and a tool request", () => {
  expect(cost(null)).toMatch(/not known/);
  expect(cost({ requests: 0 })).toBe("No calls counted");
  expect(cost({ requests: 1, usd: null })).toBe("No price reported");
  expect(cost({ requests: 2, usd: 0, unknownRequests: 1 })).toBe("$0.00 and 1 call without a price");
  expect(cost({ requests: 5, usd: 3.2, unknownRequests: 2 })).toBe("$3.20 and 2 calls without a price");
  expect(records(null, 1)).toBe("No record yet");
  expect(records(1, 60001)).toBe("Last record 1 minute ago");
  expect(records(1, 120001)).toBe("Last record 2 minutes ago");
  expect(records(10000, 1)).toMatch(/ahead/);
  expect(deadline(null, 0)).toBe("No end time given");
  expect(deadline(10, 11)).toBe("Time is up");
  expect(deadline(60000, 0)).toBe("1 minute left");
  expect(deadline(172800000, 0)).toBe("2 days left");
  expect(request(item)).toMatchObject({ title: "<b> wants to use save", to: "./approvals?agent=a&approval=a%26b" });
});

test("the deadline uses the server clock, unknown sources and missing names do not give an all-clear", () => {
  const open = { ...item, expiresTs: 5000 };
  const row = { ...base, waiting: { ...waiting, items: [open] } };
  expect(day({ ...row, now: 4999 }).title).toBe("One thing needs you.");
  expect(day({ ...row, now: 5000 }).kind).toBe("partial");
  expect(day({ ...base, waiting: { ...waiting, items: [{ ...item, you: "unknown" }] } }).kind).toBe("partial");
  expect(day({ ...base, waiting: { ...waiting, sources: { ...sources, memory: "partly" }, items: [item] } }).title)
    .toBe("At least 1 thing needs you.");
  expect(day({ ...base, kill: { active: true, kills: [] } }).kind).toBe("stop");
  expect(request({ ...item, kind: "memory" }).to).toBe("./memory?agent=a");
  expect(request({ ...item, kind: "evidence" }).to).toBe("./auditRequests");
  expect(request({ ...item, projectId: "p&1", stage: "adapt" }).to).toBe("./a4Project?project=p%261&stage=adapt");
});
