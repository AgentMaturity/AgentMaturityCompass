/** What a person writes while the AI works: it reaches the AI, or it waits in order, and it goes out once. */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { createChatWaiting, firstWords, notSent, plainMessage, type WaitingMessage } from "../src/setup/nativeChatWaiting.js";
import { asTerminal } from "./helpers/terminalChat.js";
import { createNativeInteractiveSteering } from "../src/setup/nativeInteractiveSteering.js";

asTerminal();
beforeEach(() => { for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined); });
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

test("messages wait in their order, the last one can be taken back, and nothing stays after all are taken", () => {
  const waiting = createChatWaiting();
  for (const words of ["one", "two", "three"]) waiting.add(plainMessage(words));
  expect(waiting.show()).toEqual(["one", "two", "three"]);
  expect(waiting.takeBack()?.back()).toBe("three");
  expect(waiting.next()?.typed).toBe("one");
  expect(waiting.takeAll().map(one => one.line)).toEqual(["two"]);
  expect([waiting.next(), waiting.takeBack(), waiting.show()]).toEqual([undefined, undefined, []]);
});

test("the end of the chat names what was not sent, on one safe line each", () => {
  expect(notSent([])).toEqual([]);
  expect(notSent(["a"])).toEqual(["1 message was not sent:", "  a"]);
  expect(notSent(["a", "b"])[0]).toBe("2 messages were not sent:");
  expect(firstWords(plainMessage(`two\nlines \u001b[2J ${"x".repeat(80)}`))).toMatch(/^two lines \\u001b\[2J x+\.\.\.$/);
});

function program(connected = true) {
  const frames: { clientRequestId: string; text: string }[] = [], said: string[] = [], missed: [string, string | undefined][] = [];
  const child = Object.assign(new EventEmitter(), { connected, send: (frame: { clientRequestId: string; text: string }, done: (error: Error | null) => void) => { frames.push(frame); done(null); return true; } });
  const talk = createNativeInteractiveSteering({ child: child as never, workspace: process.cwd(), log: line => { said.push(line); }, error: line => { said.push(line); },
    missed: (message: WaitingMessage, why) => { missed.push([message.line, why]); }, refused: (_message, why) => { said.push(why); } });
  const answer = (at: number, result: object) => { child.emit("message", { type: "amc/native-chat-steer-result", v: 1, clientRequestId: frames[at]!.clientRequestId, result }); };
  return { child, talk, frames, said, missed, answer, ready: () => { child.emit("message", { type: "amc/native-chat-steer-ready", v: 1 }); } };
}

test("a message goes in whole; what the engine does not take waits once, however often it answers", () => {
  vi.useFakeTimers();
  const { talk, frames, said, missed, answer, ready } = program();
  talk.say(plainMessage("too early"));
  ready();
  talk.say({ ...plainMessage("[pasted text 1, 48 lines]"), whole: () => "all 48 lines" });
  for (const words of ["two", "three", "four", "five"]) talk.say(plainMessage(words));
  expect(frames.map(frame => frame.text)).toEqual(["all 48 lines", "two", "three", "four", "five"]);
  vi.advanceTimersByTime(400);
  expect(said).toEqual(Array(5).fill("The AI reads this before its next step."));
  said.length = 0;
  answer(0, { status: "consumed", turn: 1, requestEventId: "request" });
  answer(4, { status: "refused", turn: 1, reason: "This turn has reached its limit of four steering submissions." });
  answer(4, { status: "refused", turn: 1, reason: "again" });
  answer(3, { status: "not-consumed", turn: 1, reason: "The turn ended." });
  answer(2, { status: "strange" });
  talk.close();
  expect(missed).toEqual([["too early", undefined], ["five", undefined], ["four", undefined]]);
  expect(said).toEqual(["The AI got this: [pasted text 1, 48 lines]", ...["three", "two"].map(words => `AMC cannot tell whether the AI got this: "${words}". /inspect shows what is recorded.`)]);
});

test("a program that has gone, or a terminal without a person, gets nothing", () => {
  const gone = program(false);
  gone.ready(); gone.talk.say(plainMessage("late"));
  expect(gone.missed).toEqual([["late", undefined]]);
  const marked = program();
  marked.ready();
  vi.stubEnv(AGENT_ENV_MARKERS[0]!, "1");
  marked.talk.say(plainMessage("by an agent"));
  expect(marked.frames).toEqual([]);
  expect(marked.missed[0]![1]).toContain("Only the person at this terminal");
  gone.talk.close(); marked.talk.close();
});

test("a channel that breaks is said, and the message is not sent a second time", () => {
  const { child, talk, said, missed, ready } = program();
  ready();
  child.send = () => { throw new Error("closed"); };
  talk.say(plainMessage("lost"));
  expect(said[0]).toBe("AMC cannot tell whether the AI got this: \"lost\". /inspect shows what is recorded.");
  expect(missed).toEqual([]);
  talk.close();
});
