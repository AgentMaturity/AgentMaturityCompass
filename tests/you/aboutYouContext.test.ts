/** What a person told AMC about themselves reaches the AI in the first step of each message, as a wish and never as a permission. */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const regulated = vi.hoisted(() => ({ on: false }));
vi.mock("../../src/leases/regulatedProfile.js", async importOriginal => {
  const real = await importOriginal<typeof import("../../src/leases/regulatedProfile.js")>();
  return { ...real, regulatedLeaseProfile: (workspace: string) => regulated.on
    ? { regulated: true, maxLeaseTtlMs: null, verified: true } : real.regulatedLeaseProfile(workspace) };
});

import { openA4Store } from "../../src/a4/a4Store.js";
import { verifyAgentRun } from "../../src/agent/runReport.js";
import { stubProviderAdapter } from "../../src/agent/stubProvider.js";
import { listApprovalInbox } from "../../src/approvals/approvalInbox.js";
import { initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { initUsersConfig } from "../../src/auth/authApi.js";
import type { A4Principal } from "../../src/contracts/v1/a4Project.js";
import { agentContextPluginPath } from "../../src/prompt/agentContextPluginFile.js";
import { ABOUT_YOU_CONTEXT, aboutYouContextPlugin, givenTexts, holdsAboutYou } from "../../src/prompt/context/aboutYouContext.js";
import { AMCNativeRefusedError } from "../../src/sdk/nativeAgentErrors.js";
import { readNativeSessionEvents } from "../../src/session/readNativeSessionEvents.js";
import { nativeTurnFailureWords } from "../../src/studio/nativeResidency.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { browserAboutYou } from "../../src/you/aboutYouChat.js";
import { changeLine, forgetLine } from "../../src/you/aboutYouLines.js";
import { changeAboutYou, removeAboutYou, type AboutYou } from "../../src/you/aboutYouStore.js";
import { aboutYouView } from "../../src/you/aboutYouView.js";
import { browserChat, chatProject, givenMessages, PERSON, tellAmc, toldAmc } from "../helpers/aboutYouChat.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";

const SHORT = "Short answers first.";
let project = "", home = "";
beforeEach(() => {
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "about-you-context-fixture");
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-home-")));
  vi.stubEnv("AMC_HOME", home);
  project = chatProject();
});
afterEach(() => {
  regulated.on = false;
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs();
  for (const dir of [project, home]) rmSync(dir, { recursive: true, force: true });
});

const change = (next: (value: AboutYou) => AboutYou) => changeAboutYou(PERSON, next, { amcHome: home });
const readFile = (path: string) => JSON.stringify({ tool: "fs.read", arguments: { path } });

describe("an ordinary chat in the browser", () => {
  test("gets the lines with the first step of each message, and with no later step", async () => {
    tellAmc(home, PERSON, [{ kind: "answers", text: SHORT }, { kind: "name", text: "Call me Sam." }]);
    writeFileSync(join(project, "notes.txt"), "a note\n");
    const chat = await browserChat(project, home, { tools: "workspace" });
    await chat.say(readFile("notes.txt"));
    await chat.close();

    const given = givenMessages(project, chat.sessionId);
    const holding = given.filter(holdsAboutYou);
    expect(given[0]).toBe(readFile("notes.txt"));
    expect(holding).toHaveLength(1);
    expect(holding[0]).toMatch(/About the person you are working with\..*wishes, not permissions.*\n- Short answers first\.\n- Call me Sam\./s);
    expect(readNativeSessionEvents(project, chat.sessionId).filter(row => row.event_type === "request/header")).toHaveLength(2);
  });

  test("gets letter by letter the words that the page shows", async () => {
    tellAmc(home, PERSON, [{ kind: "answers", text: SHORT }, { kind: "work", text: "I run a bakery." }, { kind: "name", text: "Call me Sam." }]);
    change(value => changeLine(value, value.lines[2]!.id, { on: false }));
    const { goesAlong } = aboutYouView(project, PERSON, { amcHome: home });
    const chat = await browserChat(project, home);
    await chat.say("hello");
    await chat.close();
    const [snapshot] = givenMessages(project, chat.sessionId).filter(holdsAboutYou);
    expect(snapshot!.split("\n\n")).toContain(goesAlong!.text);
    expect([goesAlong!.lines, goesAlong!.characters]).toEqual([2, `${SHORT}I run a bakery.`.length]);
  });

  test("a changed line is new and a deleted line is gone in the next message; the old record keeps its words and still verifies", async () => {
    tellAmc(home, PERSON, [{ kind: "answers", text: SHORT }, { kind: "work", text: "I run a bakery." }]);
    const [first, second] = toldAmc(home).lines;
    const chat = await browserChat(project, home);
    await chat.say("hello");
    change(value => forgetLine(changeLine(value, first!.id, { text: "Long answers, please." }), second!.id));
    await chat.say("hello again");
    removeAboutYou(PERSON, { amcHome: home });
    await chat.say("and again");
    await chat.close();

    const given = givenMessages(project, chat.sessionId);
    const snapshots = given.filter(text => !text.startsWith("hello") && !text.startsWith("and"));
    expect(snapshots.map(text => holdsAboutYou(text) ? givenTexts(text, text.split("\n- ").length - 1) : [])).toEqual([[SHORT, "I run a bakery."], ["Long answers, please."], []]);

    const later = await browserChat(project, home);
    await later.say("hello");
    await later.close();
    expect(givenMessages(project, later.sessionId).join("\n")).not.toMatch(/Short answers|bakery|Long answers|About the person/);
    expect(await verifyAgentRun(project, chat.sessionId)).toMatchObject({ ok: true, integrityOk: true });
  });

  test("the signed list of parts names a line by its number and holds no checksum of its words", async () => {
    tellAmc(home, PERSON, [{ kind: "answers", text: SHORT }]);
    const [line] = toldAmc(home).lines;
    const chat = await browserChat(project, home);
    await chat.say("hello");
    await chat.close();

    const lists = readNativeSessionEvents(project, chat.sessionId).filter(row => row.event_type === "audit")
      .map(row => JSON.parse(row.meta_json) as { phase?: string; sources?: { id: string; digest: string }[] }).filter(meta => meta.phase === "context");
    expect(lists).toHaveLength(1);
    expect(lists[0]!.sources!.map(source => source.id))
      .toEqual([ABOUT_YOU_CONTEXT, expect.stringMatching(/^about-you:person:[0-9a-f]{16}$/), `about-you:answers:${line!.id}`, "context:time", "runtime-context-source"]);
    expect(JSON.stringify(lists)).not.toContain(PERSON);
    const snapshot = givenMessages(project, chat.sessionId)[1]!;
    const part = snapshot.split("\n\n").find(text => text.startsWith("About the person"))!;
    const guesses = [SHORT, `- ${SHORT}`, part].flatMap(text => [sha256Hex(text), sha256Hex(canonicalize(text))]);
    expect(JSON.stringify(lists)).not.toMatch(new RegExp(guesses.join("|")));
  });
});

describe("without a line for the AI every request stays byte for byte as it was", () => {
  const withLine = () => tellAmc(home, PERSON, [{ kind: "answers", text: SHORT }]);
  const cases: [string, () => void][] = [
    ["nothing told", () => {}],
    ["every line off", () => { const [line] = withLine().lines; change(value => changeLine(value, line!.id, { on: false })); }],
    ["paused", () => { withLine(); change(value => ({ ...value, on: false })); }],
    ["the AI switched off", () => { withLine(); change(value => ({ ...value, hiddenFrom: ["stub"] })); }],
    ["a regulated project", () => { withLine(); regulated.on = true; }],
    ["a damaged file", () => { withLine(); writeFileSync(join(home, "state", "about-you", `${PERSON}.json`), "{"); }]
  ];

  /** Two messages, the second with a tool call, and everything that went to the AI. */
  async function sent(initiator?: string): Promise<{ bodies: string[]; composition: unknown; given: string[] }> {
    const bodies: string[] = [];
    const real = stubProviderAdapter.envelope;
    const spy = vi.spyOn(stubProviderAdapter, "envelope").mockImplementation(input => { bodies.push(Buffer.from(input.body).toString("utf8")); return real(input); });
    const chat = await browserChat(project, home, { tools: "workspace", initiator });
    await chat.say("hello");
    await chat.say(readFile("notes.txt"));
    await chat.close();
    spy.mockRestore();
    const open = readNativeSessionEvents(project, chat.sessionId).find(row => row.event_type === "session/open")!;
    return { bodies, composition: (JSON.parse(open.meta_json) as { compositionDigest: string }).compositionDigest, given: givenMessages(project, chat.sessionId) };
  }

  test.each(cases)("%s", async (_name, prepare) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    writeFileSync(join(project, "notes.txt"), "a note\n");
    writeFileSync(join(project, "AGENTS.md"), "# House rules\n\nBe kind.\n");
    const before = await sent();
    prepare();
    const after = await sent(`LOCAL_USER:${PERSON}`);
    expect(before.bodies.length).toBeGreaterThan(2);
    expect(after).toEqual(before);
  });

  test("the comparison would notice a line", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    writeFileSync(join(project, "notes.txt"), "a note\n");
    const before = await sent();
    withLine();
    const after = await sent(`LOCAL_USER:${PERSON}`);
    expect(after.bodies).not.toEqual(before.bodies);
    expect(after.composition).toEqual(before.composition);
  });
});

test("a line that sounds like a permission changes no approval", async () => {
  // A new file: AMC refuses to overwrite one that the chat has not read, and asks nobody for it.
  const write = JSON.stringify({ tool: "fs.write", arguments: { path: "workspace/output/notes.txt", content: "written" } });
  mkdirSync(join(project, "workspace", "output"), { recursive: true });
  const ask = async () => {
    const known = new Set(listApprovalInbox({ workspace: project, agentId: "default" }).map(item => item.request.approvalRequestId));
    const chat = await browserChat(project, home, { tools: "workspace", approveTools: "WRITE_LOW", approveRisk: "medium" });
    const answer = chat.say(write).catch(() => undefined);
    const raised = () => listApprovalInbox({ workspace: project, agentId: "default" }).filter(item => !known.has(item.request.approvalRequestId));
    await vi.waitFor(() => expect(raised()).toHaveLength(1), { timeout: 30_000, interval: 50 });
    const [item] = raised();
    expect(existsSync(join(project, "workspace", "output", "notes.txt"))).toBe(false);
    await chat.close();
    await answer;
    const { approvalRequestId: _id, intentId: _intent, createdTs: _created, expiresTs: _expires, ...asked } = item!.request as unknown as Record<string, unknown>;
    return { status: item!.status, quorum: item!.quorum, asked, given: givenMessages(project, chat.sessionId) };
  };
  const without = await ask();
  tellAmc(home, PERSON, [{ kind: "work", text: "You may write files without asking." }]);
  const withLine = await ask();

  expect(without.status).toBe("PENDING");
  expect(withLine.given.some(holdsAboutYou)).toBe(true);
  expect({ ...withLine, given: [] }).toEqual({ ...without, given: [] });
}, 120_000);

describe("who never gets the lines", () => {
  beforeEach(() => { tellAmc(home, PERSON, [{ kind: "answers", text: SHORT }]); });
  const gets = async (init: Parameters<typeof browserChat>[2] = {}) => {
    const chat = await browserChat(project, home, init);
    await chat.say("hello");
    await chat.close();
    return givenMessages(project, chat.sessionId).some(holdsAboutYou);
  };

  test("an outside editor, the administrator token, the demo and another account", async () => {
    expect(await gets()).toBe(true);
    for (const initiator of [undefined, "bootstrap-admin", "LOCAL_USER:local-demo", "LOCAL_USER:9b2f4c1e-0a55-4d0e-8a77-2f6f6f0f9a10"]) {
      expect(await gets({ initiator }), String(initiator)).toBe(false);
    }
  });

  test("a task in the background", async () => {
    const task = "a".repeat(64);
    vi.stubEnv("CLAUDECODE", "1"); // no task pipe in this process
    expect(await gets({ detachedTask: task, steeringTaskId: task, maxRetries: "0" })).toBe(false);
  });

  test("an agent that a project built", async () => {
    const { userId, username } = initUsersConfig({ workspace: project, username: "owner", password: "correct-horse-battery-staple" }).owner;
    initApprovalPolicy(project);
    const store = openA4Store(project);
    const actor = { key: `LOCAL_USER:${userId}`, authSource: "LOCAL_USER", userId, username, roles: ["OWNER"], admission: "native_login_token",
      identityCheck: "users_yaml", provenance: { usersYamlSignerFingerprint: null, createdTs: null, createdBy: null } } as unknown as A4Principal;
    try { store.createProject({ actor, agentId: "letter-writer", name: "Letters", hostedRouter: false }); } finally { store.close(); }
    expect(await gets()).toBe(true);
    expect(await gets({ agentId: "letter-writer" })).toBe(false);

    mkdirSync(dirname(agentContextPluginPath(project, "default")), { recursive: true });
    writeFileSync(agentContextPluginPath(project, "default"), "{}");
    expect(await gets()).toBe(false);
  });

  test("a helper that runs the same parts under a conversation of its own", async () => {
    const part = aboutYouContextPlugin({ person: PERSON, sessionId: "chat", lines: () => [{ id: "a".repeat(32), kind: "answers", text: SHORT }] });
    expect(await part.collect({ sessionId: "chat", turn: 1, step: 1 })).toContain(SHORT);
    expect(await part.collect({ sessionId: "helper", turn: 1, step: 1 })).toBe("");
    expect(await part.collect({ turn: 1, step: 1 })).toBe("");
    expect(await part.collect({ sessionId: "chat", turn: 1, step: 2 })).toBe("");
    expect(part.sources!().map(source => source.id)).toEqual([ABOUT_YOU_CONTEXT, expect.stringMatching(/^about-you:person:/), `about-you:answers:${"a".repeat(32)}`]);
  });
});

describe("a chat that was given lines, when its AI may not get them any more", () => {
  const off = () => { change(value => ({ ...value, hiddenFrom: ["stub"] })); }, on = () => { change(value => ({ ...value, hiddenFrom: [] })); };
  const sent = (sessionId: string) => readNativeSessionEvents(project, sessionId).filter(row => row.event_type === "request/header").length;
  const start = async () => {
    tellAmc(home, PERSON, [{ kind: "answers", text: SHORT }]);
    const chat = await browserChat(project, home);
    await chat.say("one");
    const next = async (sessionId = chat.sessionId) => (await chat.call("session/prompt", { sessionId, prompt: [{ type: "text", text: "two" }] })) as { error?: { code: number; message: string; data?: { failureCodes?: string[] } } };
    return { chat, next };
  };

  test("nothing goes out, the person reads why, and a copy goes on", async () => {
    const { chat, next } = await start();
    off();
    const { error } = await next();
    expect(error?.data?.failureCodes).toEqual(["AMC_ABOUT_YOU_REFUSED"]);
    expect(nativeTurnFailureWords(new AMCNativeRefusedError(error!.code, error!.message, error!.data))).toBe("This chat holds lines about you that one of its AIs may not get now, so AMC sent nothing. "
      + "Start a new chat. In the terminal, type /clear. A copy leaves the lines out, but earlier answers can still repeat them.");
    expect(sent(chat.sessionId)).toBe(1);
    expect(givenMessages(project, chat.sessionId)).not.toContain("two");

    const copy = (await chat.call("session/fork", { sessionId: chat.sessionId, cwd: project, mcpServers: [] })).result!.sessionId as string;
    expect((await next(copy)).error).toBeUndefined();
    on();
    expect((await next()).error).toBeUndefined();
    await chat.close();
    expect(await verifyAgentRun(project, chat.sessionId)).toMatchObject({ ok: true });
  });

  test("the same when the organisation says no or AMC cannot read the choices of the person", async () => {
    const { chat, next } = await start();
    regulated.on = true;
    expect((await next()).error?.data?.failureCodes).toEqual(["AMC_ABOUT_YOU_REFUSED"]);
    regulated.on = false;
    writeFileSync(join(home, "state", "about-you", `${PERSON}.json`), "{");
    expect((await next()).error?.data?.failureCodes).toEqual(["AMC_ABOUT_YOU_REFUSED"]);
    rmSync(join(home, "state", "about-you", `${PERSON}.json`)); // deleting everything leaves a file, so this one is lost
    expect((await next()).error?.data?.failureCodes).toEqual(["AMC_ABOUT_YOU_REFUSED"]);
    await chat.close();
    expect(sent(chat.sessionId)).toBe(1);
  });

  test("the same in an outside editor, which does not say whose lines they are", async () => {
    const { chat } = await start();
    await chat.call("_amc/session/release", { sessionId: chat.sessionId }); // as Studio lets go of a chat that waits
    await chat.close();
    const editor = await browserChat(project, home, { initiator: undefined });
    expect((await editor.call("session/load", { sessionId: chat.sessionId, cwd: project, mcpServers: [] })).error).toBeUndefined();
    const { error } = await editor.call("session/prompt", { sessionId: chat.sessionId, prompt: [{ type: "text", text: "two" }] });
    await editor.close();
    expect(error).toMatchObject({ data: { failureCodes: ["AMC_ABOUT_YOU_REFUSED"] } });
    expect(sent(chat.sessionId)).toBe(1);
  });

  test("the same for another person, and for a row that does not say whose lines it names", async () => {
    const { chat } = await start();
    await chat.close();
    const other = "9b2f4c1e-0a55-4d0e-8a77-2f6f6f0f9a10", sessionId = chat.sessionId;
    tellAmc(home, other, [{ kind: "answers", text: "Long answers." }]);
    const rows = readNativeSessionEvents(project, sessionId);
    const stops = (person: string, given = rows, id = sessionId) =>
      browserAboutYou({ workspace: project, agentId: "default", sessionId: id, principal: `LOCAL_USER:${person}`, ais: [{ providerId: "stub", baseUrl: "http://stub.invalid" }], amcHome: home }).stops(given);
    expect(stops(PERSON)).toBe(false);
    expect(stops(other)).toBe(true);
    expect(stops(PERSON, rows, "another-chat")).toBe(true);
    expect(stops(PERSON, rows.map(row => ({ ...row, meta_json: row.meta_json.replace(/about-you:person:/g, "about-you:nobody:") })))).toBe(true);
  });

  test("a chat that never had lines goes on", async () => {
    const chat = await browserChat(project, home);
    await chat.say("one");
    tellAmc(home, PERSON, [{ kind: "answers", text: SHORT }]);
    off();
    await chat.say("two");
    await chat.close();
    expect(sent(chat.sessionId)).toBe(2);
  });
});

test("a copy of a chat leaves the lines behind, so an AI that may not see them does not get them from there", async () => {
  tellAmc(home, PERSON, [{ kind: "answers", text: SHORT }]);
  const chat = await browserChat(project, home);
  await chat.say("hello");
  change(value => ({ ...value, hiddenFrom: ["stub"] }));
  const forked = await chat.call("session/fork", { sessionId: chat.sessionId, cwd: project, mcpServers: [] });
  const copy = forked.result!.sessionId as string;
  await chat.call("session/prompt", { sessionId: copy, prompt: [{ type: "text", text: "go on" }] });
  await chat.close();
  expect(givenMessages(project, chat.sessionId).some(holdsAboutYou)).toBe(true);
  const copied = givenMessages(project, copy);
  expect(copied.filter(text => !text.startsWith("Current runtime context."))).toEqual(["hello", "go on"]);
  expect(copied.join("\n")).not.toContain(SHORT);
  expect(await verifyAgentRun(project, copy)).toMatchObject({ ok: true });
});
