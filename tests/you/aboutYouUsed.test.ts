/** Which lines the AI got for each answer: read from the signed record of the chat, never from today's file. */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const payloads = vi.hoisted(() => ({ pruned: false }));
vi.mock("../../src/session/eventPayload.js", async importOriginal => {
  const real = await importOriginal<typeof import("../../src/session/eventPayload.js")>();
  return { ...real, readEventPayload: (...input: Parameters<typeof real.readEventPayload>) => payloads.pruned && input[1].event_type === "user/message"
    ? { status: "pruned" as const } : real.readEventPayload(...input) };
});

import { openLedger } from "../../src/ledger/ledger.js";
import { readNativeSessionEvents } from "../../src/session/readNativeSessionEvents.js";
import { changeLine, forgetLine } from "../../src/you/aboutYouLines.js";
import { changeAboutYou, removeAboutYou } from "../../src/you/aboutYouStore.js";
import { recentUses, usedAboutYou } from "../../src/you/aboutYouUsed.js";
import { aboutYouView } from "../../src/you/aboutYouView.js";
import { browserChat, chatNumber, chatProject, givenMessages, PERSON, tellAmc, toldAmc } from "../helpers/aboutYouChat.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";

const ME = `session:LOCAL_USER:${PERSON}`;
let project = "", home = "";
beforeEach(() => {
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "about-you-used-fixture");
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-home-")));
  vi.stubEnv("AMC_HOME", home);
  project = chatProject();
});
afterEach(() => { payloads.pruned = false; vi.unstubAllEnvs(); for (const dir of [project, home]) rmSync(dir, { recursive: true, force: true }); });

/** Three answers: with two lines, with one changed line, with none. Then the person deletes everything. */
async function threeAnswers(): Promise<{ chat: string; sessionId: string; ids: string[] }> {
  tellAmc(home, PERSON, [{ kind: "answers", text: "Short answers first." }, { kind: "work", text: "I run a bakery." }]);
  const ids = toldAmc(home).lines.map(line => line.id);
  const chat = await browserChat(project, home);
  await chat.say("hello");
  changeAboutYou(PERSON, value => forgetLine(changeLine(value, ids[0]!, { text: "Long answers." }), ids[1]!), { amcHome: home });
  await chat.say("hello again");
  removeAboutYou(PERSON, { amcHome: home });
  await chat.say("and again");
  await chat.close();
  return { chat: chatNumber(project, chat.sessionId), sessionId: chat.sessionId, ids };
}

describe("the lines of each answer", () => {
  test("are the words the AI got then, also after the person changed and deleted them", async () => {
    const { chat, ids } = await threeAnswers();
    expect(recentUses(project, ME)).toEqual([{ chat, at: expect.any(Number), kinds: ["answers", "work"] }]);
    expect(recentUses(project, ME + "other")).toEqual([]);
    expect(usedAboutYou(project, ME, chat)).toEqual([
      { turn: 1, lines: [{ id: ids[0], kind: "answers", text: "Short answers first." }, { id: ids[1], kind: "work", text: "I run a bakery." }] },
      { turn: 2, lines: [{ id: ids[0], kind: "answers", text: "Long answers." }] },
      { turn: 3, lines: [] }
    ]);
  });

  test("keep their number and kind when the words of the record were removed", async () => {
    const { chat, ids } = await threeAnswers();
    payloads.pruned = true;
    expect(usedAboutYou(project, ME, chat)[1]).toEqual({ turn: 2, lines: [{ id: ids[0], kind: "answers", text: null }] });
  });

  test("leave out a line about tools, which stays with AMC: no AI gets it, and the page still shows it", async () => {
    tellAmc(home, PERSON, [{ kind: "tools", text: "For texts, ask OpenAI first." }, { kind: "work", text: "I run a bakery." }]);
    const [tools, work] = toldAmc(home).lines;
    const chat = await browserChat(project, home);
    await chat.say("hello");
    await chat.close();
    const given = givenMessages(project, chat.sessionId).join("\n"), signed = readNativeSessionEvents(project, chat.sessionId).map(row => row.meta_json).join("\n");
    for (const record of [given, signed]) expect(record).not.toMatch(/ask OpenAI|about-you:tools/);
    expect(given).toContain("I run a bakery.");
    expect(signed).toContain(`about-you:work:${work!.id}`);
    expect(usedAboutYou(project, ME, chatNumber(project, chat.sessionId))).toEqual([{ turn: 1, lines: [{ id: work!.id, kind: "work", text: "I run a bakery." }] }]);
    const { lines, goesAlong } = aboutYouView(project, PERSON, { amcHome: home });
    expect(lines).toMatchObject([{ id: tools!.id, kind: "tools", on: true }, { id: work!.id }]);
    expect(goesAlong).toEqual({ text: expect.not.stringContaining("ask OpenAI"), lines: 1, characters: "I run a bakery.".length });
  });

  test("are empty for a chat that has no answer yet", () => {
    expect(usedAboutYou(project, ME, chatNumber(project, null))).toEqual([]);
  });
});

describe("a chat that is not shown", () => {
  const code = (run: () => unknown) => { try { run(); return null; } catch (error) { return [(error as { code?: string }).code, (error as { statusCode?: number }).statusCode]; } };

  test("somebody else's chat looks like no chat at all", async () => {
    const other = chatNumber(project, null, "9b2f4c1e-0a55-4d0e-8a77-2f6f6f0f9a10");
    for (const chat of [other, "a".repeat(64), "../../etc/passwd", ""]) expect(code(() => usedAboutYou(project, ME, chat)), chat).toEqual(["CHAT_NOT_FOUND", 404]);
  });

  test("a chat whose description was changed by hand says nothing about the lines", () => {
    const chat = chatNumber(project, null), path = join(project, ".amc", "studio-native-tasks", `${chat}.json`);
    writeFileSync(path, readFileSync(path, "utf8").replace('"revision":1', '"revision":2'));
    expect(code(() => usedAboutYou(project, ME, chat))).toEqual(["CHAT_UNREADABLE", 409]);
  });

  test("a record that was changed by hand says nothing about the lines", async () => {
    const { chat, sessionId } = await threeAnswers();
    const ledger = openLedger(project);
    try {
      ledger.db.exec("DROP TRIGGER IF EXISTS prevent_update_evidence_events");
      for (const { name } of ledger.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'evidence_events'").all() as { name: string }[]) ledger.db.exec(`DROP TRIGGER "${name}"`);
      ledger.db.prepare("UPDATE evidence_events SET meta_json = replace(meta_json, 'about-you:answers', 'about-you:tools') WHERE session_id = ?").run(sessionId);
    } finally { ledger.close(); }
    expect(code(() => usedAboutYou(project, ME, chat))).toEqual(["CHAT_UNREADABLE", 409]);
  });
});
