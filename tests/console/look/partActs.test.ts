import { afterEach, expect, test, vi } from "vitest";
import { cleanupGovernanceFixtures } from "../../governor/governanceFixture.js";
import { inWorld, kept as worldsIn, partWorlds, type World } from "./planWorld.js";
import { ok, no } from "./makeAnswers.js";
import { loadPart, mountPart, partActs } from "../../../src/console/assets/make/part.js";
import { renderPart } from "../../../src/console/assets/make/partView.js";
import { nextMove } from "../../../src/console/assets/a4Start.js";

afterEach(() => { vi.unstubAllGlobals(); cleanupGovernanceFixtures(); });

test("real revisions from the four plan states lead through the questions and an identical retry after reload", async () => {
  const worlds = await worldsIn("partQuestions", partWorlds);
  const posts: { path: string; body: { answers: object[]; clientRequestId: string } }[] = [];
  const kept = new Map<string, string>(), assign = vi.fn();
  const session = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) };
  vi.stubGlobal("sessionStorage", session);
  vi.stubGlobal("location", { assign, origin: "http://127.0.0.1", pathname: "/console/a4" });
  vi.stubGlobal("window", { location, dispatchEvent() {} });
  vi.stubGlobal("document", { querySelector: () => ({ focus() {} }), getElementById: () => null });
  let world: World = worlds.setup!;
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const path = new URL(url, "http://127.0.0.1").pathname;
    const read = inWorld(world)(path, "GET");
    if (init.method === "POST") posts.push({ path, body: JSON.parse(String(init.body)) });
    const response = init.method === "POST" ? posts.length === 1 ? no(502, "BAD_GATEWAY") : ok({ seq: 100 }, 201)
      : path === "/api/v1/native-tasks/options" ? ok({ providers: [{ id: "stub" }], scope: { ready: true, tools: [] } }) : read;
    if (!response || response === "gone") throw new Error(path);
    return new Response(JSON.stringify(response.body), { status: response.status, headers: { "content-type": "application/json" } });
  });
  const load = (part: string) => loadPart(world.me, new URLSearchParams("project=" + world.id + "&part=" + part));
  const api = { state: await load("setup"), me: { ...world.me, nativeCsrfToken: "stand-in" }, say() {}, set(p: object) { this.state = { ...this.state, ...p }; },
    draw(p: object) { this.set(p); } };
  const page = () => String(renderPart(api.state));
  const next = () => partActs.next("", null, api);
  const input = (part: string, value: string) => {
    const field = Object.assign(new EventTarget(), { dataset: { part }, value, querySelector: () => ({ innerHTML: "" }) });
    const dispose = mountPart(field, api);
    field.dispatchEvent(new Event("input"));
    dispose();
  };
  for (const choice of ["faster replies", "advise", "stub"]) {
    expect(page()).toContain(`data-val="${choice}"`);
    partActs.pick(choice, null, api);
    await next();
  }
  expect(page()).toContain('data-val="native" aria-pressed="true"');
  await next();
  expect(page()).toContain("Write the plan");
  await partActs.write("", null, api);
  api.state = await load("setup");
  expect(page()).toContain("Try again");
  await partActs.write("", null, api);
  expect(posts[0]?.body.clientRequestId).toBeTruthy();
  expect(posts[1]).toEqual(posts[0]);
  expect(posts[0]?.body.answers).toHaveLength(4);
  expect(posts[2]).toEqual({ path: `/api/v1/a4/projects/${world.id}/stages/assemble/understand`, body: { expectedHeadSeq: 100, clientRequestId: expect.any(String) } });
  expect(kept.size).toBe(0);
  expect(assign).toHaveBeenCalledWith(`./a4Project?project=${world.id}&stage=assemble`);
  for (const [name, part] of [["rules", "rules"], ["live", "live"], ["unresolved", "rules"], ["reader", "rules"]] as const) {
    world = worlds[name]!;
    api.state = await load(part);
    const s = api.state;
    const move = nextMove({ ...s, allowed: s.readiness.allowed, me: world.me, gates: [] } as never) as { now: string; act?: { href?: string } };
    if (name !== "reader") expect(move.act?.href).toContain("&part=" + part);
    if (name === "rules") {
      for (const value of ["support staff", "en", "none"]) {
        expect(page()).toContain(`data-val="${value}"`);
        partActs.pick(value, null, api);
        await next();
      }
      const left = Number(/Question 4 of (\d)/.exec(page())?.[1]) - 3;
      expect(move.now).toBe(`AMC has ${left + 3} short questions for this part. You can leave ${left + 1} of them open.`);
      for (let i = 0; i < 7 && api.state.current; i++) await partActs.later("", null, api);
      expect(page()).toContain("AMC can go on with this.");
      await partActs.write("", null, api);
      expect(posts[3]?.body.answers).toEqual([
        { questionId: "audiences", value: ["support staff"] }, { questionId: "languages", value: ["en"] },
        { questionId: "useCases", value: ["none"] }
      ]);
    }
    if (name === "live") {
      partActs.pick("compose", null, api);
      await next();
      input("destinationRef", "https://host/path");
      await next();
      expect(page()).toContain("Use a lowercase host");
      input("destinationRef", "amc.example.internal:443");
      api.state = await load("live");
      expect(page()).toContain('value="amc.example.internal:443"');
      await next();
      expect(page()).toContain("practice AI has no route");
      input("text", "sample");
      input("stagingRoutes", "/openai");
      input("productionRoutes", "/openai");
      await next();
      expect(page()).toContain('data-val="gateway:llm" aria-pressed="true"');
      await next();
      partActs.pick("30,60000", null, api);
      await next();
      expect(page()).toContain("That is all AMC needs.");
      await partActs.write("", null, api);
      expect(posts[5]?.body.answers).toEqual(Object.entries({
        target: "compose", destinationRef: "amc.example.internal:443", modelAllowlist: ["sample"],
        stagingRoutes: ["/openai"], productionRoutes: ["/openai"], leaseScopes: ["gateway:llm"],
        budgetRequestsPerMinute: "30", budgetTokensPerMinute: "60000"
      }).map(([questionId, value]) => ({ questionId, value })));
    }
    if (name === "unresolved") {
      expect(move.now).toContain("What does it do?");
      api.state = await load("rules&ask=useCases");
      expect(page()).toContain("Question 1 of 1");
      // AMC asked for this answer and no request can be open, so the plan is written without a second question.
      expect(api.state.project.step).toBe("proposed");
      partActs.pick("none", null, api);
      await next();
      await partActs.write("", null, api);
      expect(posts.slice(7).map(({ path }) => path.split("/").at(-1))).toEqual(["answers", "understand"]);
    }
    if (name === "reader") {
      expect(page()).toContain("You can read them here");
      expect(page()).not.toContain("data-act=");
    }
    expect(page().match(/<h1>/g)).toHaveLength(1);
    expect(page()).not.toMatch(/undefined|NaN|\[object/);
  }
}, 180_000);

test.each(["suggested", "another", "left", "error"])("the list of models respects the current choice after %s", async outcome => {
  const server = await import("../../../src/console/assets/chat/server.js");
  const state = { current: "providers", providers: [{ id: "gemini-audio", credential: { configured: true } }],
    edits: { providers: { providers: "" } }, ais: {} as Record<string, { why?: string }> };
  const set = (patch: object) => Object.assign(state, patch);
  const api = { state, set, draw: set };
  const read = vi.spyOn(server, "modelsOf").mockImplementation(async () => {
    if (outcome === "another") state.edits.providers.providers = "stub";
    if (outcome === "left") state.current = "path";
    if (outcome === "error") throw new Error("No models here");
    return { models: [{ id: "first" }, { id: "second" }], suggested: "second" };
  });
  try {
    await partActs.pick("gemini-audio:", null, api);
    expect(read).toHaveBeenCalledWith("gemini");
    expect(state.edits.providers.providers).toBe(outcome === "suggested" ? "gemini-audio:second" : outcome === "another" ? "stub" : "gemini-audio:");
    if (outcome === "error") expect(state.ais["gemini-audio:"]?.why).toContain("No models here");
    if (outcome === "suggested") {
      await partActs.pick("gemini-audio:", null, api);
      expect(read).toHaveBeenCalledOnce();
    }
  } finally { read.mockRestore(); }
});
