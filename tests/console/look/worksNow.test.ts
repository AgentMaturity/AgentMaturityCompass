import { describe, expect, test } from "vitest";
import { stopActs } from "../../../src/console/assets/agentPage/actions.js";
import { now, nowRows } from "../../../src/console/assets/run/now.js";
import { view as home } from "../../../src/console/assets/home/view.js";
import { checkPage, states } from "./pageStates.js";
import { acts, view } from "../../../src/console/assets/run/runs.js";
import { ok, screen } from "./runBrowser.js";

const T1 = "a".repeat(64), T2 = "b".repeat(64), at = 9000;
const run = (more: object) => ({ agentId: "agent0", state: "running", startedTs: at, sinceTs: at, mine: true, alive: true, chat: true, helpers: [], ...more });
const work = (tasks: object[], actions: object[] = [], chats: object = {}) => ({ tasks, actions, chats, working: tasks.length, unknownEnds: 0, complete: true });
const chat = (taskId: string, more: object = {}) => ({ taskId, agentId: "agent0", title: "Letter <b>", state: "running", revision: 3, ...more });
const page = (w: unknown, more: object = {}) => String(now({ ...states()[0]!, work: w, ...more }));

describe("what works now", () => {
  test("one list over all agents: own chats with a name and Stop, the work of others with neither", () => {
    const shown = page(work([run({ taskId: T1, helpers: [{ startedTs: at, id: "h1", name: "reader <i>" }] }), run({ agentId: "other", mine: false }), run({ mine: false, chat: false })],
      [{ agentId: "agent0", command: true, alive: true, startedTs: at, taskId: T1 }], { [T1]: chat(T1) }));
    for (const words of ["Letter &lt;b&gt;", "Notes · since", "reader &lt;i&gt;", "A command in the background", "Stop ends this command together with its chat",
      "A chat of another person", "A run from a terminal or another program", "./stop-all"]) expect(shown).toContain(words);
    expect([...shown.matchAll(/data-act="(\w+)" data-val="([^"]+)"/g)].map(m => m.slice(1))).toEqual([["stopWork", T1], ["stopOne", `${T1} h1`], ["endChat", T1]]);
    checkPage(String(view({ ...states()[0]!, tasks: { tasks: [] }, sessions: { sessions: [] }, work: work([run({ taskId: T1 })], [], { [T1]: chat(T1) }) })), { ...stopActs, ...acts });
  });

  test("an ended run is not in the list, and what AMC cannot know is said", () => {
    expect(nowRows(work([run({ state: "watched" }), run({ state: "released", alive: false }), run({ state: "idle", alive: "unknown" }), run({ taskId: T2 })], [], { [T2]: chat(T2, { state: "idle" }) }))).toEqual([]);
    const unknown = page(work([run({ mine: false, chat: false, state: "unknown", alive: "unknown" })]));
    expect(unknown).toContain("AMC cannot tell whether this still works.");
    expect(unknown).not.toMatch(/stopped|data-act/);
    expect(page(work([]))).toContain("Nothing works at this moment.");
    expect(page({ ...work([]), complete: false })).toContain("AMC could not read every record");
    expect(page(null)).toContain("AMC could not check what works now.");
    expect(page(undefined)).toBe("");
    // A command that goes on after the answer keeps its chat in the list.
    expect(page(work([run({ taskId: T1, state: "idle" })], [{ agentId: "agent0", command: true, alive: true, startedTs: at, taskId: T1 }], { [T1]: chat(T1, { state: "idle" }) }))).toContain("The answer is there.");
  });

  test("Home counts it and leads there", () => {
    const shown = (working: number) => String(home({ ...states()[0]!, agents: [], tasks: { tasks: [chat(T1)] }, waiting: { items: [] }, runtime: { working, tasks: [] } }));
    expect(shown(1)).toContain("1 thing works now");
    expect(shown(3)).toMatch(/href="\.\/agent-runs\?agent=agent0">3 things work now/);
    expect(shown(0)).not.toContain("now</a>");
  });
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") screen("agent-runs", async ({ page: seen, answers, console: base }) => {
  const fallback = answers.instead, asked: string[] = [];
  let state = "running", helpers: object[] = [{ startedTs: Date.now(), id: "h1", name: "reader" }], others = true;
  answers.instead = (url, method) => {
    if (url.endsWith("/runtime/now")) return ok({ generatedTs: Date.now(), ...work([run({ agentId: "notes", taskId: T1, sinceTs: Date.now(), helpers }), ...(others ? [run({ agentId: "default", mine: false })] : [])],
      [{ agentId: "notes", command: true, alive: true, startedTs: Date.now(), taskId: T1 }]) });
    if (url.endsWith("/native-tasks")) return ok({ tasks: [chat(T1, { agentId: "notes", state, createdAt: at, updatedAt: at, provider: "stub" })] });
    if (method === "POST" && url.includes(T1)) {
      asked.push(url.split(T1)[1]!);
      if (url.endsWith("/cancel")) state = "idle";
      if (url.endsWith("/helpers/h1/stop")) helpers = [];
      return ok({});
    }
    return fallback?.(url, method) || false;
  };
  await seen.goto(base + "/agent-runs?agent=notes");
  const list = seen.locator(".r-working");
  expect(await list.evaluate(section => getComputedStyle(section).position)).not.toBe("absolute"); // in the page, not over it
  await list.getByRole("button", { name: "Stop helper reader" }).click();
  await seen.getByText("Asked this helper to stop. The chat goes on.").waitFor();
  expect(await list.innerText()).not.toContain("reader");
  await list.getByRole("button", { name: "Stop Letter <b>" }).click();
  await list.getByText("The answer is there.").waitFor();
  others = false;
  await list.getByRole("button", { name: "Stop the command and its chat" }).click();
  await seen.getByText("The command and its chat have ended.").waitFor();
  expect(asked).toEqual(["/helpers/h1/stop", "/cancel", "/release"]);
  expect(await list.innerText()).not.toContain("another person");
  if (process.env.AMC_LOOK_PICTURES) { state = "running"; others = true; helpers = [{ startedTs: Date.now(), id: "h1", name: "reader" }]; await seen.reload(); await list.getByText("reader", { exact: true }).waitFor(); }
}, async page => { await page.getByText("Nothing works at this moment.").waitFor(); });
