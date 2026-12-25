import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test as run, vi } from "vitest";
import { budgetUsageSnapshot } from "../src/budgets/budgets.js";
import { deriveRequestsFromEvents } from "../src/llm/request/deriveRequest.js";
import { display } from "../src/studio/programHistory.js";
import { authenticatedHistory } from "../src/studio/nativeTaskProjection.js";
import { cleanupGovernanceFixtures } from "./governor/governanceFixture.js";
import { programStudio } from "./programHarness.js";

const test = run.skipIf(process.platform !== "darwin");

afterEach(() => {
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
});
async function chat() {
  const studio = await programStudio();
  appendFileSync(
    studio.standIn,
    `
    else {
      const fs = require("node:fs");
      const input = fs.readFileSync(0,"utf8");
      fs.appendFileSync(process.env.HOME+"/received",JSON.stringify({input,keys:Object.keys(process.env),cwd:fs.readdirSync("."),args:process.argv.slice(2)})+"\\n");
      const q = JSON.parse(input).at(-1).text;
      if (q === "wait") setInterval(()=>{},1000);
      else {
        console.log(JSON.stringify({type:"thread.started",thread_id:"fixture"}));
        console.log(JSON.stringify({type:"turn.started"}));
        console.log(JSON.stringify({type:"item.completed",item:{type:q==="tool"?"command_execution":"agent_message",id:"1",text:"A short answer."}}));
        console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:10,cached_input_tokens:0,output_tokens:2}}));
      }
    }
  `
  );
  const start = { ...(await studio.review()), helperId: "codex", clientRequestId: randomUUID(), prompt: "First question 🦊" };
  return { ...studio, start };
}
test("Codex receives the exact signed personal chat on stdin, once per submission, and seals on close", async () => {
  const s = await chat();
  const { call, start } = s;
  try {
    expect(await call("", { ...start, tools: "none" })).toMatchObject({ status: 400 });
    const result = await call("", start);
    expect(result).toMatchObject({ status: 202, data: { state: "running", revision: 1 } });
    const path = "/" + result.data.taskId;
    expect((await call("", start)).data).toEqual(result.data);
    expect(await call("", { ...start, prompt: "changed" })).toMatchObject({ status: 409 });
    const live = await fetch(s.base + path + "/live");
    expect(live.status).toBe(200);
    await vi.waitFor(async () => expect((await call(path)).data.task.state).toBe("ready"), { timeout: 15000 });
    const turn = { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Next" };
    expect(await call(path + "/turn", turn)).toMatchObject({ status: 202, data: { revision: 2 } });
    await vi.waitFor(
      async () =>
        expect((await call(path)).data.events.map((e: { text: string }) => e.text)).toEqual([
          start.prompt,
          "A short answer.",
          turn.prompt,
          "A short answer.",
        ]),
      { timeout: 15000 }
    );
    await live.body?.cancel();
    const first = { role: "user", text: start.prompt };
    const received = readFileSync(join(s.home, "received"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(received.map((r) => r.input)).toEqual([
      JSON.stringify([first]),
      JSON.stringify([first, { role: "assistant", text: "A short answer." }, { role: "user", text: "Next" }]),
    ]);
    for (const r of received) {
      // macOS itself adds the last name to every program it starts.
      expect(r.keys.filter((key: string) => key !== "__CF_USER_TEXT_ENCODING").sort()).toEqual(["HOME", "LC_ALL", "PATH"]);
      expect(r.cwd).toEqual([]);
      expect(r.args.join(" ")).not.toContain(start.prompt);
    }
    expect(await call(path + "/close", { expectedRevision: 2 })).toMatchObject({ data: { state: "closed" } });
    const file = join(s.workspace, ".amc/program-chats", result.data.taskId + ".json");
    const envelope = JSON.parse(readFileSync(file, "utf8"));
    const history = authenticatedHistory(s.workspace, envelope.descriptor.sessionId, "default");
    expect(deriveRequestsFromEvents(s.workspace, history.stored).map((r) => r.status)).toEqual(["reconstructed", "reconstructed"]);
    expect(history.events.at(-1)?.event_type).toBe("session/close");
    s.current.auth = { ...s.person, userId: s.alice.userId };
    expect(await call(path)).toMatchObject({ status: 404 });
    expect((await call("")).data.tasks).toEqual([]);
    s.current.auth = s.person;
    writeFileSync(file, JSON.stringify({ ...envelope, signature: "broken" }));
    expect(await call(path)).toMatchObject({ status: 409, code: "HISTORY_UNAVAILABLE" });
  } finally {
    await s.close();
  }
}, 60000);
test("a tool frame fails closed, explicit resume sends nothing and stop ends a silent process", async () => {
  const s = await chat();
  try {
    const result = await s.call("", { ...s.start, prompt: "tool" });
    const path = "/" + result.data.taskId;
    await vi.waitFor(async () => expect((await s.call(path)).data.task.state).toBe("stopped"), { timeout: 15000 });
    expect((await s.call(path)).data.events.map((e: { kind: string }) => e.kind)).not.toContain("answer");
    // The refused reply reported no size. It counts at an assumed one, and the person can go on at once.
    expect(budgetUsageSnapshot(s.workspace, "default").daily).toMatchObject({ unknownLlmTokenRequests: 1, blockingUnknownLlmTokenRequests: 0 });
    expect(await s.call(path + "/resume", { ...(await s.review()), expectedRevision: 1 })).toMatchObject({ data: { state: "ready" } });
    expect(s.launches.filter((a) => a[0] === "exec")).toHaveLength(1);
    expect(await s.call(path + "/turn", { expectedRevision: 1, clientRequestId: randomUUID(), prompt: "wait" })).toMatchObject({
      status: 202,
    });
    expect(await s.call(path + "/stop", { expectedRevision: 2 })).toMatchObject({ data: { state: "stopped" } });
    expect((await s.call(path)).data.events.at(-1)).toMatchObject({ kind: "failure" });
  } finally {
    await s.close();
  }
}, 60000);

test("an answer goes on while somebody reads the chat, and ends two minutes after the last look", async () => {
  const s = await chat();
  const real = globalThis.setTimeout, waits: (() => void)[] = [];
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== 120_000) return real(run, ms, ...rest);
    waits.push(run);
    return real(() => undefined, 1);
  }) as typeof setTimeout);
  try {
    const path = "/" + (await s.call("", { ...s.start, prompt: "wait" })).data.taskId;
    expect(waits).toHaveLength(1);
    expect((await s.call(path)).data.task.state).toBe("running");
    expect(waits).toHaveLength(2);
    waits.at(-1)!();
    await vi.waitFor(async () => expect((await s.call(path)).data.task.state).toBe("stopped"), { timeout: 15000 });
  } finally {
    await s.close();
  }
}, 60000);

test("a changed copy after status never gets the question, and status text cannot supply a login", async () => {
  const s = await chat();
  try {
    writeFileSync(
      s.standIn,
      `
      const fs = require("node:fs");
      if (process.argv[2] === "login") {
        console.error("Logged in using ChatGPT");
        fs.copyFileSync("/bin/cat", process.env.HOME + "/codex");
      }
    `
    );
    expect(await s.call("", s.start)).toMatchObject({ status: 409, code: "PROGRAM_CHANGED" });
    expect(s.launches).toEqual([["login", "status"]]);
    writeFileSync(s.standIn, 'console.error("not sure: Logged in using ChatGPT")');
    expect(await s.call("/helpers/codex/status", await s.review())).toMatchObject({
      data: { signIn: "unknown", payment: "unknown", next: "open-program" },
    });
    expect((await s.call("")).data.tasks).toEqual([]);
  } finally {
    await s.close();
  }
}, 60000);

test("whole answers cross the record limit without losing Unicode and remove directional controls from the view", async () => {
  const s = await chat();
  try {
    const body = readFileSync(s.standIn, "utf8").replace('text:"A short answer."', 'text:"x ".repeat(32767)+"🦊"+"\\u202e"+" end"');
    writeFileSync(s.standIn, body);
    const result = await s.call("", s.start);
    expect(result.status).toBe(202);
    const path = "/" + result.data.taskId;
    await vi.waitFor(async () => expect((await s.call(path)).data.task.state).toBe("ready"), { timeout: 15000 });
    const events = (await s.call(path + "?cursor=1")).data.events;
    expect(events).toHaveLength(1);
    expect(events[0].text === "x ".repeat(32767) + "🦊 end").toBe(true);
    expect((await s.call(path + "?cursor=1&cursor=2")).status).toBe(400);
  } finally {
    await s.close();
  }
}, 60000);

test("retries stay in one account and agent, and passive reads never start Codex", async () => {
  const s = await chat();
  try {
    const first = await s.call("", s.start);
    const path = "/" + first.data.taskId;
    await vi.waitFor(async () => expect((await s.call(path)).data.task.state).toBe("ready"), { timeout: 15000 });
    const count = s.launches.length;
    const next = { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "next" };
    expect((await s.call(path + "/turn", { ...next, expectedRevision: 2 })).status).toBe(409);
    for (let i = 0; i < 2; i++) {
      const live = await fetch(s.base + path + "/live");
      expect(live.status).toBe(200);
      await live.body?.cancel();
      expect((await s.call("")).data.tasks).toHaveLength(1);
      expect((await s.call("/helpers")).status).toBe(200);
    }
    s.current.auth = { ...s.person, userId: s.alice.userId };
    for (const suffix of ["", "/live", "/turn", "/stop", "/close", "/resume"]) {
      const body = suffix === "/turn" ? next : suffix === "/resume" ? { ...await s.review(), expectedRevision: 1 }
        : suffix === "" || suffix === "/live" ? undefined : { expectedRevision: 1 };
      expect((await s.call(path + suffix, body)).status).toBe(404);
    }
    s.current.auth = s.person;
    vi.stubEnv("AMC_AGENT_ID", "another");
    expect((await s.call(path)).status).toBe(404);
    expect((await s.call("", { ...s.start, ...await s.review() })).status).toBe(409);
    vi.stubEnv("AMC_AGENT_ID", "default");
    expect((await s.call(path)).data.events).toHaveLength(2);
    expect(s.launches).toHaveLength(count);
    const tabs = await Promise.all([s.call(path + "/turn", next), s.call(path + "/turn", next)]);
    expect(tabs.map(t => t.status).sort()).toEqual([202, 409]);
    await vi.waitFor(async () => expect((await s.call(path)).data.task.state).toBe("ready"), { timeout: 15000 });
    expect((await s.call(path + "/turn", next)).data.revision).toBe(2);
    expect((await s.call(path + "/turn", { ...next, prompt: "other" })).status).toBe(409);
    expect(s.launches.filter(args => args[0] === "exec")).toHaveLength(2);
  } finally {
    await s.close();
  }
}, 60000);

test("a changed version, signer or executable cannot receive a follow-up", async () => {
  const s = await chat();
  try {
    const first = await s.call("", s.start);
    const path = "/" + first.data.taskId;
    await vi.waitFor(async () => expect((await s.call(path)).data.task.state).toBe("ready"), { timeout: 15000 });
    const send = () => s.call(path + "/turn", { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "next" });
    const body = readFileSync(s.standIn, "utf8");
    writeFileSync(s.standIn, body.replace("1.2.3", "1.2.4"));
    expect(await send()).toMatchObject({ status: 409, code: "PROGRAM_CHANGED" });
    s.verified.mockReturnValueOnce(null);
    expect(await send()).toMatchObject({ status: 409, code: "PROGRAM_CHANGED" });
    writeFileSync(s.standIn, body.replace('console.log("codex-cli 1.2.3")',
      '(console.log("codex-cli 1.2.3"), require("fs").copyFileSync("/bin/cat", process.env.HOME+"/codex"))'));
    const admitted = await send();
    if (admitted.status === 202)
      await vi.waitFor(async () => expect((await s.call(path)).data.task.state).toBe("stopped"), { timeout: 15000 });
    else expect(admitted.code).toBe("PROGRAM_CHANGED");
    expect(s.launches.filter(args => args[0] === "exec")).toHaveLength(1);
  } finally {
    await s.close();
  }
}, 60000);

test("the display strips terminal formatting before redaction and leaves HTML as plain data", async () => {
  const s = await chat();
  try {
    const text = "a\u001b[31mb\u001b[0m\u200bc\u2060\ufeff\u202e <b>fixture</b> s\u001b[31mk\u200d-" + "x".repeat(35);
    writeFileSync(s.standIn, readFileSync(s.standIn, "utf8").replace('"A short answer."', JSON.stringify(text)));
    const result = await s.call("", s.start);
    const path = "/" + result.data.taskId;
    await vi.waitFor(async () => expect((await s.call(path)).data.task.state).toBe("ready"), { timeout: 15000 });
    const answer = (await s.call(path)).data.events.at(-1).text;
    expect(answer.startsWith("abc <b>fixture</b> ")).toBe(true);
    expect(answer.includes("xxxxx")).toBe(false);
    const whole = "\u0928\u092e\u0938\u094d\u200d\u0924\u0947 \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \u{1f469}\u200d\u2695\ufe0f"; // Hindi, Persian, one emoji
    expect(display(whole)).toBe(whole);
  } finally {
    await s.close();
  }
}, 60000);

test("history beyond 128 KiB refuses the next question before launch", async () => {
  const s = await chat();
  try {
    writeFileSync(s.standIn, readFileSync(s.standIn, "utf8").replace('"A short answer."', '"a ".repeat(65536)'));
    const result = await s.call("", s.start);
    const path = "/" + result.data.taskId;
    await vi.waitFor(async () => expect((await s.call(path)).data.task.state).toBe("ready"), { timeout: 15000 });
    expect(await s.call(path + "/turn", { expectedRevision: 1, prompt: "next", clientRequestId: randomUUID() }))
      .toMatchObject({ status: 413, code: "CHAT_FULL" });
    expect(s.launches).toHaveLength(3);
  } finally {
    await s.close();
  }
}, 60000);
