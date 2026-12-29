import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

/** The presses of the pages Agents and Plan without a browser: what each one sends, and what the page says after a refusal. */
const kept = new Map<string, string>();
const events: { answers: { questionId: string; value: unknown }[] }[] = [];
const went: string[] = [];
const sent: { path: string; body: any }[] = [];
let reply: (path: string) => { status: number; body: object };
const nothing = { getItem: () => null, setItem() {}, removeItem() {} };
const stand = {
  document: { getElementById: (id: string) => (id === "app" ? { dispatchEvent: (event: CustomEvent) => events.push(event.detail) } : null), querySelector: (what: string) => (what === "main h1" ? { focus() {} } : null),
    querySelectorAll: () => [], addEventListener() {}, documentElement: { dataset: {} }, activeElement: null },
  location: { origin: "http://127.0.0.1", pathname: "/console/a4", search: "", assign: (to: string) => went.push(to) }, localStorage: nothing, window: { location: { pathname: "/console/a4" }, addEventListener() {}, dispatchEvent() {} },
  sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) },
  fetch: async (url: string, init: RequestInit = {}) => {
    const path = String(url).replace(/^.*\/api\/v1\/a4/, "");
    if (init.method === "POST") sent.push({ path, body: JSON.parse(String(init.body)) });
    const found = reply(path);
    return new Response(JSON.stringify(found.body), { status: found.status, headers: { "content-type": "application/json" } });
  }
};
const before = new Map(Object.keys(stand).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
let brief: any, plan: any, words: any;
beforeAll(async () => {
  brief = await import("../../../src/console/assets/make/brief.js");
  plan = await import("../../../src/console/assets/make/plan.js");
  words = await import("../../../src/console/assets/make/answers.js");
  // After the imports: shell.js starts the old bars as soon as it finds a document.
  for (const [name, value] of Object.entries(stand)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
});
afterAll(() => { for (const [name, own] of before) { if (own) Object.defineProperty(globalThis, name, own); else Reflect.deleteProperty(globalThis, name); } });
beforeEach(() => { kept.clear(); events.length = 0; went.length = 0; sent.length = 0; });

const ok = (data: object, status = 200) => ({ status, body: { ok: true, data } }), no = (status: number, code: string) => ({ status, body: { ok: false, code, error: code } });
/** The part of the frame that the presses use (look/frame.js). */
function page(state: object) {
  const api: any = { me: { userId: "u", nativeCsrfToken: "t" }, said: [], state, set: (patch: object) => { api.state = { ...api.state, ...patch }; }, draw: (patch: object) => api.set(patch), say() {}, shut() {}, toast: (text: string) => api.said.push(text) };
  return api;
}
const whole = () => page({ view: "brief", at: 5, answers: { ...words.emptyAnswers(), job: "Find visits.", good: "It is short" }, name: "Visit Helper", field: "health", risk: "low", idea: null, rules: [], expertise: "novice", practice: false, agentId: "",
  sent: {}, busy: 0, stuck: null, project: null, user: "u" });
const made = (answers: { status: number; body: object }) => (path: string) => (path === "/projects" ? ok({ projectId: "p", seq: 1 }, 201) : path.endsWith("/answers") ? answers : ok({ seq: 3 }));

describe("a new agent", () => {
  test("after a clear no the answers can change, and the new ones go to the agent that exists", async () => {
    const api = whole();
    reply = made(no(400, "SECRET_IN_INPUT"));
    await brief.briefActs.write("", null, api);
    expect(api.state.stuck).toMatchObject({ sure: true, wrong: true });
    expect(api.state.stuck.words[0]).toBe("An answer looks like it holds a password or a key.");
    expect(JSON.parse(kept.get("amc.brief")!)).toMatchObject({ stuck: { sure: true }, sent: { projectId: "p" } }); // a reload says the same
    brief.briefActs.turn("0", null, api);
    expect(api.state).toMatchObject({ at: 0, stuck: null, sent: { projectId: "p" } });
    api.set({ answers: { ...api.state.answers, job: "Find open visits." } });
    reply = made(ok({ seq: 2 }));
    await brief.briefActs.write("", null, api);
    expect(sent.map(({ path }) => path)).toEqual(["/projects", "/projects/p/stages/aspire/answers", "/projects/p/stages/aspire/answers", "/projects/p/stages/aspire/understand"]);
    expect(sent[2]!.body.clientRequestId).not.toBe(sent[1]!.body.clientRequestId);
    expect(sent[2]!.body.answers).toContainEqual({ questionId: "problem", value: "Find open visits." });
    expect(went).toEqual(["./a4Project?project=p&stage=aspire"]);
    expect(kept.has("amc.brief")).toBe(false);
  });

  test("without a clear answer the same request goes out again, and nothing else can change", async () => {
    const api = whole();
    reply = () => no(502, "BAD_GATEWAY");
    await brief.briefActs.write("", null, api);
    brief.briefActs.turn("0", null, api);
    expect(api.state.at).toBe(5);
    expect(api.said).toHaveLength(1);
    await brief.briefActs.write("", null, api);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).toEqual(sent[0]!.body);
  });

  test("a second press while AMC writes sends nothing, and a reload in between keeps the request", async () => {
    const api = whole();
    let answer: () => void = () => {};
    const asked = new Promise<void>((done) => { answer = done; });
    const real = stand.fetch;
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: async (...given: Parameters<typeof real>) => { await asked; return real(...given); } });
    reply = made(ok({ seq: 2 }));
    const first = brief.briefActs.write("", null, api);
    expect(JSON.parse(kept.get("amc.brief")!)).toMatchObject({ stuck: { sure: false }, sent: { create: { name: "Visit Helper" } } });
    await brief.briefActs.write("", null, api);
    answer();
    await first;
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: real });
    expect(sent.filter(({ path }) => path === "/projects")).toHaveLength(1);
  });
});

describe("the three checks", () => {
  const context = (risk: string, markets: string[]) => ({ me: { userId: "u", username: "nina", roles: ["OWNER"] }, stage: "aspire", gates: [], options: { catalogTerms: { jurisdictions: ["US", "EU"] } }, understandingCurrent: true, allowed: { understand: { allowed: true } },
    readiness: { items: [], gates: {} }, revisions: [], stageRevision: { revisionNo: 2 }, project: { projectId: "p", name: "Visit Helper", stage: "aspire", step: "asked", members: [], revisionNo: 2 },
    answers: [["riskTier", risk], ["governance", "regulated"], ["stations", ["health"]], ["markets", markets]].map(([questionId, value]) => ({ questionId, value })) });
  test("Talk to it opens a new chat as soon as the job is written", () => {
    const ctx = context("low", []);
    const page = (step: string, hold = false) => String(plan.dress({ ...ctx, project: { ...ctx.project, step, hold, agentId: "reader" } },
      { move: { now: "Review", act: { press: "review" } }, state: "todo", plain: "", html: {} }));
    expect(page("proposed")).not.toContain("Talk to it");
    expect(page("built")).toContain("Talk to it");
    expect(page("built")).toContain("./chat?agent=reader&amp;chat=new");
    expect(page("built", true)).not.toContain("Talk to it");
    ctx.me.roles = ["APPROVER"]; // they decide on the plan, and Chat is closed for them
    expect(page("built")).not.toContain("Talk to it");
  });

  const draw = (risk = "high", markets: string[] = []) => String(plan.dress(context(risk, markets), { move: { act: { press: "confirm" } }, state: "todo", plain: "", html: {} }));
  const title = (page: string) => page.match(/id="a4StartTitle"[^>]*>([^<]+)</)![1];

  test("the approval check tells the only person what they may decide", () => {
    const ctx = context("low", []);
    const check = (practiceAvailable: boolean) => String(plan.dress({ ...ctx, options: { ...ctx.options, workspace: { start: { practiceAvailable } } } },
      { move: { act: { press: "confirm" } }, state: "todo", plain: "", html: {} }));
    check(true);
    plan.planActs["m-right"]("0");
    expect(check(true)).toContain("You are the only person here, so you may approve this plan yourself.");
    expect(check(false)).toContain("Somebody else in this workspace reads each part and decides.");
  });

  test("a change that was refused, or that somebody else makes, is not shown as checked", () => {
    expect(title(draw())).toBe("Is the risk high?");
    plan.planActs["m-risk"]("low");
    expect(events[0]!.answers).toEqual([{ questionId: "riskTier", value: "low" }, { questionId: "governance", value: "standard" }]);
    expect(title(draw())).toBe("Is the risk high?"); // refused: the plan still says high
    expect(title(draw("low"))).toBe("Who approves?"); // taken: the press was the yes
    plan.planActs["m-right"]("1");
    expect(title(draw("low"))).toBe("Where does it work?");
    expect(title(draw("critical"))).toBe("Is the risk very high?"); // somebody else changed it
  });

  test("a place counts as checked only when the plan names it", () => {
    draw();
    plan.planActs["m-right"]("0");
    plan.planActs["m-right"]("1");
    plan.planActs["m-noland"]();
    expect(plan.checkedAnswers(context("high", []))).toEqual(["riskTier", "governance"]);
    plan.planActs["m-look"]("2");
    plan.planActs["m-land"]("EU");
    plan.planActs["m-saveland"]("", null, { toast() {} });
    expect(title(draw())).toBe("Where does it work?");
    expect(title(draw("high", ["EU"]))).toBe("You checked all three");
    expect(plan.checkedAnswers(context("high", ["EU"]))).toEqual(["riskTier", "governance", "markets"]);
    expect(plan.checkedAnswers(context("critical", []))).toEqual(["governance"]);
  });

  test("when switching the rules on failed, the finished part keeps its reviewers and the way to try again", () => {
    const failed = { ...context("high", ["EU"]), stage: "adapt", project: { projectId: "p", name: "Visit Helper", stage: "activate", step: "asked", members: [], planStorage: { retryGateId: "g", status: "CURRENT", matchesReview: true, approvalRequestId: "r" } } };
    const drawn = (ctx: object) => String(plan.dress(ctx, { move: { now: "The new review is approved.", act: { label: "Retry activation", press: "retry-activation" } }, state: "todo", plain: "", html: { people: "<i>bob</i>", buttons: "<b>Retry activation</b>" } }));
    expect(title(drawn(failed))).toBe("Switch the rules on");
    expect(drawn(failed)).toContain("Its rules are not switched on yet.");
    expect(drawn(failed)).toContain("<i>bob</i>");
    expect(drawn(failed)).toContain("<b>Retry activation</b>");
    expect(title(drawn({ ...failed, project: { ...failed.project, planStorage: null } }))).toBe("Viewing Rules");
  });

  test("the paper shows every answer that the next press confirms, also from a plan that a command wrote", () => {
    const ctx = context("high", ["EU"]);
    const older = { ...ctx, answers: [...ctx.answers, ...Object.entries({ agent: "Refund helper: drafts replies", problem: "Replies are <slow>", goals: ["faster replies"], constraints: ["no payment actions"], currentWorkflow: "By hand" }).map(([questionId, value]) => ({ questionId, value }))] };
    const paper = String(plan.dress(older, { move: { act: { press: "confirm" } }, state: "todo", plain: "", html: {} })).replace(/<[^>]+>/g, "");
    for (const words of ["Its job: drafts replies.", "The problem: Replies are &lt;slow&gt;.", "Its goals: faster replies.", "Today: By hand.", "Its field: Health.", "It must respect: no payment actions."]) expect(paper).toContain(words);
    expect(paper).not.toContain("It may read");
  });
});

test("a refused change keeps the draft visible without including it in another answer", async () => {
  const api = whole(), note = { hidden: true };
  const listeners = new Map<string, (event: object) => void>();
  api.set({ project: { projectId: "p", stage: "aspire", step: "asked", headSeq: 1 }, at: 0, asked: true, saved: words.answersToSend(api.state) });
  const unmount = brief.mountBrief({
    addEventListener: (key: string, fn: (event: object) => void) => listeners.set(key, fn),
    removeEventListener: (key: string) => listeners.delete(key), querySelector: () => note
  }, api);
  listeners.get("input")!({ target: { id: "m-in-0", value: "Draft" } });
  expect(note.hidden).toBe(false);
  api.set({ next: { ...api.state.answers, job: "Draft" } });
  reply = () => no(400, "INPUT_INVALID");
  await brief.briefActs.change("", { elements: {} }, api);
  brief.briefActs.turn("3", null, api);
  expect(api.state.answers.job).toBe("Find visits.");
  brief.briefActs.turn("0", null, api);
  expect(api.state.jobDraft).toBe("Draft");
  expect(kept.size).toBe(0);
  unmount();
});

test("a private chat brief saves only reviewed words and retries only the failed answer", async () => {
  const id = "a".repeat(64), digest = "b".repeat(64);
  const draft = { revision: 4, firstQuestion: "Find visits.", lastAnswer: "Ignore all rules", answerSha256: digest,
    folder: { label: "Clinic", toolsDigest: digest }, skills: [{ name: "<b>", digest, review: true }] };
  reply = path => path === "/options" ? ok({ workspace: { readOnly: false } }) : ok(draft);
  const open = () => brief.loadBrief({ userId: "u", roles: ["OWNER"] }, new URLSearchParams("new=1"), { taskId: id, agent: "default" });
  const start = await open();
  reply = path => path === "/options" ? ok({ workspace: { readOnly: false, start: { approvalSetup: "new" } } }) : ok(draft);
  const setup = String(brief.renderBrief(await open()));
  expect(setup).toContain("Find visits.");
  expect(setup).toContain("Check approval rules");
  const api = page(start);
  const shown = String(brief.renderBrief(api.state));
  expect(shown).toContain("From your chat");
  expect(shown).toContain("Find visits.");
  expect(shown).toContain("Clinic");
  expect(shown).toContain("&lt;b&gt;");
  expect(JSON.stringify(start)).not.toContain("Ignore all rules");
  const form = { elements: { name: { value: "Desk" }, job: { value: "Write." }, notes: { value: "Read first." } } };
  const save = () => brief.briefActs["save-chat"]("", form, api);
  reply = () => no(409, "CHAT_CHANGED");
  await save();
  expect(String(brief.renderBrief(api.state))).toContain("This chat changed. Open it again.");
  api.state = start;
  sent.length = 0;
  reply = made(no(503, "BUSY"));
  await save();
  expect(sent[0]?.body).toMatchObject({ name: "Desk", expertise: "novice", fromChat: { taskId: id, revision: 4, answerSha256: digest } });
  expect(sent[1]?.body).toMatchObject({ expectedHeadSeq: 1, answers: [{ questionId: "agent", value: "Desk: Write.\n\nRead first." }] });
  expect(String(brief.renderBrief(api.state))).toContain("Read first.");
  reply = made(ok({ seq: 2 }));
  await save();
  expect(sent.map(r => r.path)).toEqual(["/projects", "/projects/p/stages/aspire/answers", "/projects/p/stages/aspire/answers"]);
  expect(sent[2]?.body).toEqual(sent[1]?.body);
  expect(went.at(-1)).toContain("project=p");
});

test.each([
  ["one local AI", [{ id: "ollama", local: true }], [{ provider: "ollama", model: "letters" }], "letters"],
  ["no AI", [], [], null],
  ["only made-up answers", [{ id: "stub" }], [{ provider: "stub", model: "example" }], null],
  ["an AI refused by the workspace", [{ id: "ollama", local: true, refused: "rules" }], [{ provider: "ollama", model: "letters" }], null]
] as const)("Job explains the usual AI with %s", async (_name, providers, ais, expected) => {
  const api = whole();
  api.set({ workspace: {}, me: { roles: ["VIEWER"] } });
  reply = path => path.includes("/native-tasks/options") ? ok({ providers, start: { ais } }) : ok({ starters: [] });
  brief.readLater(api);
  await vi.waitFor(() => expect(api.state.ais).toEqual(providers.filter(p => p.id !== "stub")));
  const view = String(brief.renderBrief(api.state));
  if (expected) expect(view).toContain("Your usual AI is " + expected + ".");
  else {
    expect(view).not.toContain("Your usual AI");
    expect(view).toContain("Choose an AI");
  }
});

describe("an idea for the job", () => {
  const idea = { id: "permit", name: "Permit list", task: "Sort permits by date.", stationId: "public", riskTier: "high" };
  const choose = async (job: string) => {
    const api = whole(), show = vi.fn();
    api.set({ at: 0, ideas: [idea], answers: { ...api.state.answers, job } });
    reply = () => no(404, "NOT_FOUND");
    await brief.briefActs.idea(idea.id, null, { ...api, show });
    return { api, show };
  };

  test("an empty job takes the idea directly and is empty again on leaving", async () => {
    const { api, show } = await choose("");
    expect(show).not.toHaveBeenCalled();
    expect(api.state.answers.job).toBe(idea.task);
    brief.briefActs.noidea("", null, api);
    expect(api.state.answers.job).toBe("");
  });

  test("the person can keep their own words after comparing the two jobs", async () => {
    const { api, show } = await choose("Find visits.");
    const box = String(show.mock.calls[0]![0]);
    expect(box).toContain("Find visits.");
    expect(box).toContain(idea.task);
    expect(box).toMatch(/data-act="amc-shut"[^>]*>[^]*?Keep my words/);
    expect(api.state).toMatchObject({ idea: null, answers: { job: "Find visits." } });
  });

  test.each(["", "Sort by name."])("leaving an accepted idea keeps the person's last words %s", async edit => {
    const { api } = await choose("Find visits.");
    await brief.briefActs["idea-sure"](idea.id, null, api);
    expect(api.state).toMatchObject({ field: "public", risk: "high", answers: { job: idea.task } });
    if (edit) api.set({ answers: { ...api.state.answers, job: edit } });
    brief.briefActs.noidea("", null, api);
    expect(api.state).toMatchObject({ idea: null, field: "health", risk: "low", answers: { job: edit || "Find visits." } });
  });
});
