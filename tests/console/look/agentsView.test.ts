import { expect, test } from "vitest";
import { view } from "../../../src/console/assets/agents/view.js";
import { acts } from "../../../src/console/assets/agents/actions.js";
import { checkPage, states } from "./pageStates.js";

test("every visible agent opens by id and all controls work in each state", () => {
  for (const state of states()) checkPage(String(view(state)), acts);
  const many = String(view(states()[2]));
  expect(many).toContain("100 agents");
  expect(many).toContain("./agent?agent=agent99");
  expect(many).toContain("Download as CSV");
  expect(many).toContain("Download as JSON");
  expect(many).toContain("&lt;b&gt;");
  expect(String(view(states()[4]))).not.toContain("New agent");
});

test("the prepared agent stays in Pro until it works, with both ways to start in Simple", () => {
  const row = { agentId: "default", agentName: "Default Agent", primaryTask: "support", lastSeenTs: 1, registered: true };
  const inventory = { agents: [row], unregistered: [], lastSeenKnown: true };
  const s = { ...states()[0], id: "default", freeze: undefined, inventory };
  const page = String(view(s));
  checkPage(page, acts);
  expect(page).toContain("No agent yet");
  expect(page).toContain("Give an agent a job");
  expect(page.match(/class="btn go/g)).toHaveLength(1);
  expect(page).toContain("./connect?what=agent");
  expect(page).toMatch(/class="pro"[^]*Prepared by AMC[^]*Default Agent/);
  expect(page).not.toMatch(/One agent|>support<|At work and watched/);
  for (const patch of [{ tasks: { tasks: [{ agentId: "default", provider: "ollama", turnEndReason: "complete" }] } },
    { inventory: { ...inventory, agents: [{ ...row, watchedRuns: 2 }] } },
    { inventory: { ...inventory, agents: [{ ...row, agentName: "Letters" }] } },
    { inventory: { ...inventory, agents: [{ ...row, freeze: { active: true, incidentIds: ["incident_a"] } }] } }]) {
    const active = String(view({ ...s, ...patch }));
    expect(active).toContain("One agent.");
    expect(active).not.toContain("Prepared by AMC");
  }
});

test("the demo cannot read projects, but a real error still shows", () => {
  const s = { ...states()[0], me: { userId: "local-demo" }, projects: null, projectsError: "DEMO_REFUSED" };
  expect(String(view(s))).not.toMatch(/could not read the projects|Only the agents AMC could check|This is the example/);
  expect(String(view({ ...s, projectsError: 500 }))).toContain("could not read the projects");
  expect(String(view({ ...states()[0], projects: null, projectsError: 403 }))).toContain("Your role cannot see");
});

test("only watched agents have no workspace stop action or empty totals", () => {
  const watched = { agentId: "notes", hooks: [{ provider: "codex", controlVerified: false, state: "installed" }] };
  const s = { ...states()[0], inventory: { agents: [watched], unregistered: [] } };
  const page = String(view(s));
  expect(page).toContain("One agent is only watched. AMC cannot stop it.");
  expect(page).not.toMatch(/Stop every agent|0 live|0 stopped|<h2>Stops/);
  expect(String(view({ ...s, inventory: { agents: [watched, { ...watched, agentId: "two" }] } }))).toContain("Two agents are only watched");
  expect(String(view({ ...s, inventory: { agents: [watched, { agentId: "two" }] } }))).toContain("Stop every agent");
});

const limits = (missing: string[], hook?: object, agentName: string | null = "Letters") => {
  const row = { agentId: "letters", agentName, owner: missing.includes("an owner") ? null : "Mina", registered: true, missing, hooks: hook ? [hook] : [] };
  const page = String(view({ ...states()[0], inventory: { agents: [row], unregistered: [], lastSeenKnown: true } }));
  return page.split('data-label="Owner and limits">')[1]!.split("</td>")[0]!;
};

test.each([
  { missing: "an owner", words: "amc fleet tag letters --owner" },
  { missing: "a budget", words: "amc budgets init" },
  { missing: "a qualified runtime release", hook: { provider: "pi", releaseWarning: "Install Pi 2." }, words: "Install Pi 2." },
  { missing: "verified control", hook: { provider: "claude-code", state: "installed", mode: "control" }, words: "Start it once in this folder." },
  { missing: "verified control", hook: { provider: "claude-code", state: "installed", mode: "observe" }, words: "AMC only watches Claude Code." },
  { missing: "verified control", hook: { provider: "pi", state: "installed", mode: "control" }, words: "The connection to Pi needs a look." }
])("the agent list offers one next step for $words", ({ missing, hook, words }) => {
  const cell = limits([missing], hook);
  expect(cell).toContain(words);
  expect(cell.match(/<p>/g)).toHaveLength(1);
  if (missing === "verified control") expect(cell).toContain(">Connections</a>");
  if (missing === "a budget") expect(cell).toContain("AMC found no daily limit");
});

test("the owner column keeps only the name when nothing is missing", () => {
  expect(limits([]).trim()).toBe("Mina");
  expect(limits(["an owner"], undefined, null).trim()).toBe("Owner unknown");
});
