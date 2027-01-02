/**
 * The skills of a person in a browser chat, through the same HTTP routes the page uses: accept an imported one, remove it,
 * get it back, keep a new one from a chat, bring one from Claude Code, and what a skill closes stays closed. The chats run in their own processes from
 * `dist`, so build after a change in `src`. Stand-in model only: nothing here is a real-model result.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { bringPlaces } from "../src/importers/bringFinder.js";
import { importSkillsAndSettings } from "../src/importers/configImport.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import type { SkillCard } from "../src/skills/skillDesk.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { madeUpHome, stateOf } from "./helpers/otherPrograms.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

const CHATS = "/api/v1/native-tasks";
let fixture: PublicTaskFixture;
beforeAll(async () => {
  clearAgentMarkersForTest();
  // Studio and its chat process need the same real home, even when the temporary directory is under /var.
  const home = realpathSync(process.env.HOME!);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("AMC_CLAUDE_HOME", join(home, ".claude"));
  fixture = await publicTaskHttpFixture();
}, 180_000);
afterAll(async () => { await fixture?.close(); vi.unstubAllEnvs(); if (fixture) rmSync(fixture.root, { recursive: true, force: true }); });

const passwordOf = (identity: string): string => fixture.identities[identity]!.password;
const skills = (path = "", body?: object, identity = "owner") => fixture.request(`/api/v1/skills${path}`, { ...(body === undefined ? {} : { body }), identity });
const cardOf = async (name: string): Promise<SkillCard> => ((await skills()).body.data.skills as SkillCard[]).find(one => one.name === name)!;
/** One press on the page, about exactly the version that is listed now. */
const decide = async (name: string, decision: "accept" | "remove", password = passwordOf("owner"), identity = "owner") =>
  skills(`/${name}/decision`, { decision, digest: (await cardOf(name)).digest, password }, identity);

/** What the rows of one kind in a chat's record hold. */
const texts = (sessionId: string, kind: string): string[] => fixture.history(sessionId).events.filter(row => row.event_type === kind).map(row => {
  const read = readEventPayload(fixture.workspace, row);
  return read.status === "ok" ? read.bytes.toString("utf8") : "";
});
async function start(prompt: string, more: object = {}) {
  const started = await fixture.request(CHATS, { body: { ...fixture.input(prompt), ...more } });
  expect(started.status, JSON.stringify(started.body)).toBeLessThan(300);
  return fixture.settle(started.body.data.taskId);
}
/** Studio keeps four chats open at once. */
const putAway = ({ taskId, revision }: { readonly taskId: string; readonly revision: number }) => fixture.control(taskId, "release", revision);
/** Starts a chat with this line, and returns every text its record says the AI was given as the person's side. */
async function chat(prompt: string): Promise<{ state: string; given: string }> {
  const task = await start(prompt), given = texts(task.sessionId!, "user/message").join("\n");
  if (task.state === "idle") await putAway(task);
  return { state: task.state, given };
}

async function refusedSkill(prompt: string, name: string, body: string, removed = false): Promise<void> {
  const reply = await fixture.request(CHATS, { body: fixture.input(prompt) });
  expect(reply.status).toBe(removed ? 404 : 409);
  expect(reply.body).toMatchObject({ ok: false, code: "NATIVE_SKILL_NOT_STARTED", error: removed ? "AMC has no skill /" + name + ". Skills of this folder count once somebody trusts it on the page Folders." : expect.stringContaining(`skill "${name}" is not loaded`) });
  expect(reply.body).not.toHaveProperty("data");
  expect(JSON.stringify(reply.body)).not.toContain(body);
}

it("a chat loads an imported skill when a person types /name after the owner accepted it on the page, not before and not after they removed it", async () => {
  const other = join(fixture.root, "made-up-claude");
  mkdirSync(join(other, "skills", "weekly-report"), { recursive: true });
  writeFileSync(join(other, "skills", "weekly-report", "SKILL.md"),
    "---\nname: weekly-report\ndescription: Write the weekly report.\n---\nList what was done, then what is open.\n");
  expect(importSkillsAndSettings(other, { write: true }).skills).toMatchObject([{ name: "weekly-report", action: "copied" }]);
  const worked = "List what was done, then what is open.";

  expect(await cardOf("weekly-report")).toMatchObject({ state: "waiting", start: null, acceptedBy: null });
  await refusedSkill("/weekly-report for July", "weekly-report", worked);

  const wrong = await decide("weekly-report", "accept", "not-the-password");
  expect([wrong.status, wrong.body.code, wrong.body.error]).toEqual([403, "PASSWORD_WRONG", "That is not your password. Nothing was changed."]);
  expect((await decide("weekly-report", "accept")).body.data).toMatchObject({ state: "ready", start: "/weekly-report", acceptedBy: fixture.identities.owner!.username });
  const after = await chat("/weekly-report for July");
  expect(after.state).not.toBe("failed");
  expect(after.given).toContain("# Skill: weekly-report");
  expect(after.given).toContain(worked);

  expect((await decide("weekly-report", "remove")).body.data).toMatchObject({ state: "refused", start: null });
  await refusedSkill("/weekly-report for August", "weekly-report", worked, true);
  expect((await decide("weekly-report", "accept")).body.data).toMatchObject({ state: "ready" });
  expect((await chat("/weekly-report for August")).given).toContain(worked);
}, 240_000);

it("a way of working that the owner keeps from a chat is there for the next one", async () => {
  const kept = await skills("", { name: "weekly-letter", about: "The weekly letter.", text: "Write it for $50 or less, in three lines.", password: passwordOf("owner") });
  expect([kept.status, kept.body.data]).toEqual([201, expect.objectContaining({ from: "Kept from a chat", state: "ready", start: "/weekly-letter" })]);
  expect((await chat("/weekly-letter to the bakery")).given).toContain("Write it for $50 or less, in three lines.");
}, 180_000);

it("what the owner brings from Claude Code waits, works in a chat after they accepted it, and the rest goes back with one press", async () => {
  const home = realpathSync(process.env.HOME!), bring = (path = "", body?: object, identity = "owner") => fixture.request(`/api/v1/bring${path}`, { ...(body === undefined ? {} : { body }), identity });
  for (const place of Object.values(bringPlaces())) expect(place.startsWith(home)).toBe(true); // Studio runs in this process, so it looks there too
  madeUpHome(home);
  const before = stateOf(`${home}/.claude`), { id: from, items: all } = (await bring()).body.data.found[0] as { id: string; items: { id: string; kind: string }[] };
  const items = all.filter(one => one.kind === "skill" || one.kind === "command").map(one => one.id), { digest } = (await bring("/preview", { from, items })).body.data;
  expect((await bring("/apply", { from, items, digest }, "viewer")).status).toBe(403);
  const copied = await bring("/apply", { from, items, digest });
  expect([copied.status, copied.body.data]).toEqual([200, expect.objectContaining({ brought: 3, of: 5 })]);

  const worked = "Write what I did yesterday.";
  expect(await cardOf("standup")).toMatchObject({ state: "waiting", from: "Brought from Claude Code" });
  await refusedSkill("/standup", "standup", worked);
  expect((await decide("standup", "accept")).body.data).toMatchObject({ state: "ready" });
  expect((await chat("/standup")).given).toContain(worked);

  expect((await bring("/undo", { undo: copied.body.data.undo })).body.data).toMatchObject({ takenBack: 2, of: 3, left: [{ name: "standup", why: "It was accepted since. Remove it under Skills." }] });
  expect((await cardOf("standup")).state).toBe("ready");
  // The two that were taken back work where they are too, after one yes.
  expect(await cardOf("git:undo")).toMatchObject({ state: "waiting", from: "Claude Code's folder" });
  expect((await decide("git:undo", "accept")).body.data).toMatchObject({ state: "ready", start: "/git:undo" });
  expect((await chat("/git:undo softly")).given).toContain("Explain how to undo the last commit: softly");
  expect(stateOf(`${home}/.claude`)).toEqual(before);
}, 240_000);

it("nobody else reads or decides, and five wrong passwords are enough", async () => {
  for (const identity of ["viewer", "ada"]) {
    expect((await skills("", undefined, identity)).status, identity).toBe(403);
    expect((await decide("weekly-letter", "remove", passwordOf(identity), identity)).status, identity).toBe(403);
  }
  // The second owner, so that the first one keeps their tries for the other tests.
  for (let tries = 0; tries < 5; tries++) expect((await decide("weekly-letter", "remove", `wrong-${tries}`, "other")).status).toBe(403);
  const late = await decide("weekly-letter", "remove", passwordOf("other"), "other");
  expect([late.status, late.body.code]).toEqual([429, "TOO_MANY_TRIES"]);
  expect((await cardOf("weekly-letter")).state).toBe("ready");
}, 60_000);

it("a tool that a skill closed stays closed after the chat was put away and goes on", async () => {
  mkdirSync(join(fixture.root, "operator-home", "skills", "noshell"), { recursive: true });
  writeFileSync(join(fixture.root, "operator-home", "skills", "noshell", "SKILL.md"), "---\nname: noshell\ndescription: Read, run nothing.\ndisallowed-tools: [bash]\n---\nOnly read.\n");
  expect((await decide("noshell", "accept")).status).toBe(200);
  /** The tools the AI was offered in a chat that began with this line, was put away, and goes on with one more. */
  const offered = async (line: string): Promise<string[]> => {
    const first = await start(line, { tools: "workspace", toolsDigest: fixture.operator.toolsDigest });
    expect(first.state, JSON.stringify(first)).toBe("idle");
    const released = await putAway(first), resumed = await fixture.control(first.taskId, "resume", released.body.data.revision);
    expect([released.body.data?.state, resumed.body.data?.state], JSON.stringify(resumed.body)).toEqual(["released", "idle"]);
    const turn = await fixture.request(`${CHATS}/${first.taskId}/turn?agentId=default`, { body: { clientRequestId: randomUUID(), expectedRevision: resumed.body.data.revision, prompt: "And now?" } });
    expect(turn.status, JSON.stringify(turn.body)).toBeLessThan(300);
    const last = await fixture.settle(first.taskId);
    expect(last.state).toBe("idle");
    await putAway(last);
    const said = texts(first.sessionId!, "user/message"); // AMC's own notes to the AI stand among them
    expect(said.filter(text => text.includes("And now?")), said.join("\n---\n")).toHaveLength(1);
    return texts(first.sessionId!, "request/tools").flatMap(row => (JSON.parse(row) as { name: string }[]).map(tool => tool.name));
  };
  expect(await offered("Hello.")).toContain("bash");
  expect(await offered("/noshell go")).toEqual([]);
}, 240_000);
