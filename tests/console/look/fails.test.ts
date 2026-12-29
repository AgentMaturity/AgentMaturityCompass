import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { CredentialVaultLockedError } from "../../../src/credentials/credentialsVault.js";
import { turnFailureWords } from "../../../src/studio/nativeResidency.js";
import { busyGuidance } from "../../../src/ledger/recordsBusy.js";
import { aiCodes } from "../../../src/llm/aiFailures.js";
import { endedBadly, failCard, kindOf } from "../../../src/console/assets/chat/fails.js";
import { stateFor } from "../../../src/console/assets/chat/flow.js";

// These render checks run without the page observer.
vi.mock("../../../src/console/assets/look/cover.js", async original => ({ ...await original<object>(), coverActs: {}, coverPerson: vi.fn(), startCover: vi.fn(), coverLine: vi.fn() }));

const CLAUDE = { provider: "anthropic", model: "claude-opus-5-6", name: "Claude Opus 5.6", leaves: null, pictures: true };
const OLLAMA = { provider: "ollama", model: "qwen3:4b", name: "", leaves: false, pictures: false };
const view = (more = {}) => ({ provider: "anthropic", model: "claude-opus-5-6", state: "failed", turnEndReason: "error", history: { status: "authenticated" }, ...more });
/** The card as a person reads it: without the tags. */
const read = (fail: object) => String(failCard({ ai: CLAUDE, text: "My question", ...fail } as never)).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const presses = (fail: object) => [...String(failCard({ ai: CLAUDE, text: "My question", ...fail } as never)).matchAll(/class="btn[ "]/g)].length;

describe("what a person reads when no answer came", () => {
  const different = "The record of this folder is not the one that this computer remembers. It may be an older copy.";
  test("a different record points to the check of the folder", () => {
    const error = `${different} AMC sends nothing to an AI until that is solved. Run amc session check.`;
    for (const kind of [kindOf({ message: error }, OLLAMA), endedBadly(view({ error })), endedBadly(view({ state: "released", error }))]) {
      const card = read({ kind });
      expect(card.startsWith(different)).toBe(true);
      expect(card).toContain("AMC sends nothing to an AI until that is solved.");
      expect(card).toContain("amc session check");
      expect(card).not.toContain("the rules of this agent");
    }
  });

  test.each(["COPY_REFUSED", "NATIVE_COPY_REFUSED"])("a chat in a copy distinguishes a different record from changed rules (%s)", code => {
    const message = "AMC cannot check the rules of this agent. Its store is not complete. Run amc verify all to see what is wrong.";
    const copy = (words: string) => kindOf({ code, status: 409, message: words }, OLLAMA);
    for (const kind of [copy(message), endedBadly(view({ error: message }))]) {
      expect(read({ kind })).toContain(different);
      expect(read({ kind })).toContain("amc session check");
    }
    expect(copy(message.replace("not complete", "not readable"))).toBe("copy");
    expect(copy(message.replace("not complete", "missing"))).toBe("copy");
    expect(copy("AMC could not check the rules of this agent: the file was changed after an owner signed it.")).toBe("copy");
  });

  test.each([
    ["NATIVE_COPY_REFUSED", "cannot use the copy of the folder"],
    ["NATIVE_SCOPE_CHANGED", "The rules for this folder changed"],
    ["NATIVE_WAY_REFUSED", "cannot work in this way"],
    ["NATIVE_TOOLS_NOT_READY", "cannot use the folder right now"],
    ["NATIVE_CREDENTIAL_LOCKED", "where AMC keeps your keys is locked"],
    ["NATIVE_SETUP_CHANGED", "This set-up does not fit"],
    ["NATIVE_MCP_CHANGED", "The tool programs of this chat changed"],
    ["NATIVE_MCP_NEEDED", "A tool program did not come along"],
    ["NATIVE_TASK_CLOSED", "This chat cannot go on"],
    ["NATIVE_TASK_RECORD_FULL", "This chat is full"],
    ["NATIVE_TASK_HISTORY_LIMIT", "no room for another chat"],
    ["NATIVE_CAPACITY", "Four chats are being answered"],
    ["NATIVE_INPUT_TOO_LARGE", "too much for one message"],
    ["NATIVE_INPUT_INVALID", "did not send this message"],
    ["NATIVE_VALUE_REFUSED", "cannot use a choice"],
    ["NATIVE_SKILL_NOT_STARTED", "could not start this skill"],
    ["NATIVE_WEB_BLOCKED", "Web search is off here"]
  ])("a quoted record message leaves the reason for %s intact", (code, reason) => {
    const message = `The text says "${different}"`;
    const card = read({ kind: kindOf({ code, status: 409, message }, OLLAMA) });
    expect(card).toContain(reason);
    expect(card).not.toContain("amc session check");
  });

  test("the page names another writer and reserves the no-send message for a busy start", () => {
    const start = turnFailureWords({ kind: "ai", revision: 1, code: "AMC_RECORDS_BUSY_BEFORE_SEND" });
    const early = read({ kind: endedBadly(view({ error: start, turnEndReason: null, history: { status: "not-started" } })) });
    expect(early).toContain("AMC sent nothing to an AI.");
    expect(early).toContain("Try again");
    const busy = { kind: endedBadly(view({ error: start, failure: { code: "AMC_RECORDS_BUSY" } })) }, later = read(busy);
    expect(later).toContain("Another program is writing");
    expect(later).toContain("Your words are kept. Your question may already have gone to the AI. Look on the page Evidence first.");
    expect(later).toContain(busyGuidance.AMC_RECORDS_BUSY[1]); // the terminal says the same
    expect(later).toMatch(/Open Evidence Try again$/);
    expect(later).not.toContain("nothing");
    expect(kindOf({ code: "NATIVE_AMC_RECORDS_BUSY_BEFORE_SEND" }, CLAUDE)).toBe("busyStart");
  });

  test.each([
    ["another program held the records", { failure: { code: "AMC_RECORDS_BUSY" } }, "Open Evidence"],
    ["a rule stopped the answer", { state: "idle", turnEndReason: "blocked" }, "Open the record"]
  ])("when %s, the card leads to the records of the agent that answered", (_, ended, press) => {
    const task = view({ taskId: "two", agentId: "front-desk", ...ended }), before = { task: { taskId: "one", agentId: "default" }, events: [] };
    const { fail } = stateFor({ can: { providers: [] }, chats: [], agent: "default", chat: before }, { task, events: [] });
    expect(String(failCard(fail))).toMatch(new RegExp(`<a[^>]*href="./evidence\\?agent=front-desk"[^>]*><span>${press}</span></a>`));
  });

  test.each([
    ["NATIVE_CAPACITY", "Four chats are being answered"],
    ["NATIVE_TASK_HISTORY_LIMIT", "no room for another chat"],
    ["NATIVE_TURN_LIMIT", "This chat is full"],
    ["NATIVE_CHAT_STOP_REACHED", "the limit that you chose"],
    ["NATIVE_MONTH_USED_UP", "your limit for this month"],
    ["NATIVE_TASK_CLOSED", "This chat cannot go on"],
    ["NATIVE_SETUP_CHANGED", "This set-up does not fit"],
    ["NATIVE_SCOPE_CHANGED", "rules for this folder changed"],
    ["NATIVE_MCP_NOT_READY", "A tool program did not come along"],
    ["NATIVE_MCP_CHANGED", "The tool programs of this chat changed"],
    ["NATIVE_CREDENTIAL_MISSING", "No key from"],
    ["NATIVE_PERSON_ONLY", "answers only you"],
    ["NATIVE_INPUT_TOO_LARGE", "too much for one message"],
    ["NATIVE_SHUTTING_DOWN", "AMC does not answer"],
    ["NATIVE_FAST_UNAVAILABLE", "Ask at the usual speed"]
  ])("the page keeps the reason for %s even when the message mentions a lock", (code, reason) => {
    const kind = kindOf({ code, message: "database is locked" }, CLAUDE);
    const card = read({ kind });
    expect(card).toContain(reason);
    expect(card).not.toContain("Another program is writing");
  });

  test("a kept agent refusal in Chat gives the terminal command and who can use it", () => {
    const error = turnFailureWords({ kind: "hook", code: "AMC_AGENT_RULES_REFUSED", revision: 1 });
    const card = read({ kind: endedBadly(view({ error })) });
    expect(card).toContain('amc session accept-head --reason "&lt;why&gt;"');
    expect(card).toContain("vault passphrase or an owner sign-in");
  });

  test("every reason that AMC can give has words of its own, a way forward, and no error code", () => {
    const cards = aiCodes.map((code) => read({ kind: endedBadly(view({ failure: { code } })) }));
    expect(new Set(cards).size).toBe(aiCodes.length);
    for (const [index, code] of aiCodes.entries()) {
      const card = cards[index]!;
      if (code === "PROXY_SIGN_IN") expect(card).toContain("Put them into HTTPS_PROXY in your own shell");
      expect(code === "PROXY_SIGN_IN" ? card.replace("HTTPS_PROXY", "") : card, code).not.toMatch(/[A-Z]+_[A-Z]+|undefined|please|!/i);
      const kind = endedBadly(view({ failure: { code } }));
      expect(presses({ kind }), code).toBe(["AIS_UNTRUSTED", "AMC_RECORDS_BUSY"].includes(code) ? 2 : 1);
      if (code === "AIS_UNTRUSTED") expect(card).toContain("Look at it and decide… Try again");
    }
  });

  test("when the company says when it goes on, the time stands there", () => {
    const soon = new Date().setHours(23, 59, 0, 0);
    const clock = new Date(soon).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    expect(read({ kind: "plan", ai: { ...CLAUDE, provider: "chatgpt" }, returnsAt: soon })).toContain(clock);
    expect(read({ kind: "fault", returnsAt: soon + 3 * 86_400_000 })).toMatch(new RegExp(`\\d+ \\w+, ${clock}|\\w+ \\d+, ${clock}`));
  });

  test("a company without contact and a program on this computer that does not run are two things", () => {
    expect(endedBadly(view({ failure: { code: "NO_CONTACT" } }))).toBe("away");
    expect(endedBadly(view({ ...OLLAMA, failure: { code: "NO_CONTACT" } }))).toBe("off");
    expect(read({ kind: "off", ai: OLLAMA })).toContain("Start Ollama on this computer");
  });

  test("a chat that never began: the page says why, as far as AMC says it, and blames no key that is there", () => {
    const why = (error: string) => endedBadly(view({ turnEndReason: null, history: { status: "not-started" }, error }));
    // AMC gives sentences and no codes here. When one of them changes, this test says so.
    const says = (file: string, words: string) => { expect(readFileSync(file, "utf8")).toContain(words); return words; };
    const noKey = says("src/studio/nativeTaskConnections.ts", "AMC has no key for this AI company.");
    const noTrust = says("src/security/workspaceTrust.ts", "then trust it with \\`amc trust workspace\\`");
    const signIn = says("src/studio/nativeTaskService.ts", "Sign in to ChatGPT again.");
    const [closed, other] = [new CredentialVaultLockedError("missing").words, new CredentialVaultLockedError("different").words];
    expect([noKey, closed, other, noTrust, signIn, "Native startup did not finish."].map(why))
      .toEqual(["missing", "locked", "locked", "untrusted", "signin", "unstarted"]);
    expect(read({ kind: "locked", why: closed })).toContain("start it again with: amc up");
    expect(read({ kind: "untrusted" })).toContain("Look at them first. Then send your words again. Look at it and decide…");
    expect(String(failCard({ kind: "untrusted", ai: CLAUDE } as never))).toContain('data-act="fo-trust"');
    expect(String(failCard({ ai: CLAUDE, text: "My question", kind: "untrusted" } as never))).toContain('data-act="fo-trust"');
    expect(read({ kind: "unstarted" })).toBe("AMC could not start this chat. Your words are kept. Try again");
  });

  test("AMC stopped in the middle of an answer: after a crash the chat is closed, and a new one takes the words", () => {
    const crashed = view({ state: "closed", turnEndReason: "cancelled", error: "The prior submission may have started." });
    expect(endedBadly(crashed, { say: "Once upon a", steps: [] })).toBe("restarted");
    expect(read({ kind: "restarted", closed: true })).toMatch(/This chat cannot go on, but a new one can take them\. Ask in a new chat$/);
    expect(read({ kind: "restarted", closed: false })).toMatch(/Try again$/);
  });

  test("an answer that came is no failure, and an empty one is", () => {
    const good = view({ state: "idle", turnEndReason: "complete" });
    expect(endedBadly(good, { say: "Yes.", steps: [] })).toBeNull();
    expect(endedBadly(good, { say: "", steps: [] })).toBe("empty");
    expect(endedBadly(view({ state: "idle", turnEndReason: "cancelled" }), { say: "", steps: [] })).toBeNull();
    expect(endedBadly(view({ turnEndReason: "interrupted" }))).toBe("restarted");
  });

  test("a chat that AMC does not copy to another AI: AMC's own reason stands there, with the way to a new chat", () => {
    const why = "This part of the chat used tools, files, pictures or sound, and AMC can copy only words. Go on from an earlier message, or start a new chat.";
    expect(kindOf(Object.assign(new Error(why), { status: 409, code: "NATIVE_FORK_UNSUPPORTED_FORMAT" }))).toBe("nocopy");
    expect(read({ kind: "nocopy", why })).toBe(`AMC could not copy this chat for the other AI. Your words are kept. ${why} Ask in a new chat`);
  });

  test("what needs an account opens the frame's own words about it, and the typed words stay", () => {
    expect(read({ kind: "account" })).toBe("This needs an account, so that AMC knows who decided. Your words are kept. Make an account, then send them again. Make an account");
    expect(String(failCard({ kind: "account", ai: CLAUDE }))).toContain('data-act="amc-account"');
  });

  test("a refused request says which kind it is, and no answer at all means that AMC does not run", () => {
    const refused = (status: number, code?: string) => kindOf(Object.assign(new Error("x"), { status, code }));
    expect([refused(401), refused(403, "NATIVE_READ_ONLY"), refused(403, "ACCOUNT_NEEDED"), refused(409, "NATIVE_TURN_LIMIT"), refused(409, "NATIVE_TASK_CLOSED"), refused(500), refused(409, "SOMETHING_NEW"), kindOf(new TypeError("Failed to fetch"))])
      .toEqual(["out", "signatures", "account", "full", "closed", "amc", "unknown", "amc"]);
  });
});

test("the four spending refusals give the right next step", () => {
  const card = (code: string) => read({ kind: endedBadly(view({ failure: { code } })) });
  expect(card("DAY_LIMIT")).toMatch(/today.*review.*Open House rules/);
  expect(card("MINUTE_LIMIT")).toMatch(/in a minute.*Try again/);
  expect(card("SIZE_UNKNOWN")).toContain("accept the unknown usage in the terminal with amc budgets reset --agent default --accept-unknown");
  expect(card("NO_PRICE")).toMatch(/no signed price.*review.*Open House rules/);
  expect(read({ kind: kindOf({ status: 403, code: "NATIVE_READ_ONLY" }) })).toContain("workspace signatures");
});

test("only a role refusal tells a reader to ask for Operator", () => {
  expect(kindOf({ status: 403, code: "HTTP_ERROR", data: { error: "requires role: OPERATOR|OWNER" } })).toBe("reader");
  for (const code of ["NATIVE_ORIGIN_REQUIRED", "NATIVE_HOST_DENIED", "NATIVE_ORIGIN_DENIED"]) {
    expect(read({ kind: kindOf({ status: 403, code }) })).toContain("address of this page");
  }
});

test("the suggestion names the destination and its cost to privacy, with a quiet choice", () => {
  const next = { provider: "openai", model: "m", name: "<GPT>", online: true, sentence: "Your words will leave this computer." };
  expect(read({ kind: "used", next })).toContain("Ask &lt;GPT&gt; instead, online");
  expect(read({ kind: "used", next })).toContain(next.sentence);
  expect(read({ kind: "used", next })).toContain("Choose another AI");
  expect(read({ kind: "used", next: { ...next, online: false } })).not.toContain(", online");
  expect(read({ kind: "busy", next: null })).toBe(read({ kind: "busy" }));
});

test.each(["prompt pack", "A4 context plugin"])("the card leads to Agents when the %s stops a regulated chat", what => {
  const error = "The agent's " + what + " does not verify under this workspace's keys. Rebuild or re-sign it, then start again.";
  const kind = endedBadly(view({ error, turnEndReason: null, history: { status: "not-started" } }));
  const card = read({ kind });
  expect(card).toContain("AMC cannot read the rules of this agent.");
  expect(card).toContain("Nothing was sent");
  expect(card).toContain("Job first, then Rules.");
  expect(card).toContain("Open Agents");
});

test.each([
  ["AMC_PROMPT_HOOK_REFUSED", "hook", "One of your hooks refused this question.", "Change my words"],
  ["AMC_PROMPT_HOOK_UNTRUSTED", "hooksWait", "AMC cannot use the hooks here as they are now.", "Try again"]
] as const)("the card for %s links to Hooks and offers another press only where the question is kept", (code, expected, title, label) => {
  const error = turnFailureWords({ kind: "hook", code, revision: 1 });
  const kind = endedBadly(view({ error }));
  expect(kind).toBe(expected);
  for (const local of [{ live: true }, { why: error }]) {
    const card = read({ kind, ...local });
    expect(card).toContain(title);
    expect(card).toContain("Open Hooks");
    expect(card).toContain(label);
    expect(String(failCard({ ai: CLAUDE, kind: expected, text: "Question", ...local }))).toContain('href="./hooks"');
    expect(read({ kind, ...local, text: "" })).not.toContain(label);
  }
  expect(read({ kind })).not.toContain(label);
});

test("a locked password program points to the key test under Connections", () => {
  const kind = endedBadly(view({ failure: { code: "KEY_PROGRAM" } }));
  expect(read({ kind })).toContain("press Test the key under Connections to see why");
});

test("a replaced chat has no retry card", () => {
  expect(endedBadly(view({ continuedBy: "child", error: "stopped" }))).toBeNull();
});

test.each([["stopped", "restarted"], ["", "empty"]])("a complete turn without text or steps and error %j gets its own card", (error, kind) => {
  expect(endedBadly(view({ state: "closed", turnEndReason: "complete", error }), { say: "", steps: [] })).toBe(kind);
});

test.each([[true, "Go on in a new chat"], [false, "Ask in a new chat"]] as const)("a closed interrupted chat offers the next step for its length (longer %s)", (longer, label) => {
  const card = read({ kind: "restarted", closed: true, longer });
  expect(card).toContain("AMC stopped before the answer was complete.");
  expect(card).toContain(label);
});

test.each(["NATIVE_TAMPERED", "NATIVE_FORK_TAMPERED", "OTHER", undefined])("a refusal and an answer asking for amc session check name the record (%s)", code => {
  const message = "Nothing was sent. Type amc session check";
  expect(kindOf({ code, message }, CLAUDE)).toBe("broken");
  const kind = endedBadly(view({ error: message, failure: { code: "NO_CONTACT" } }));
  expect(kind).toBe("broken");
  expect(read({ kind })).toContain("The record of this folder does not check out.");
});

test("an unfinished record keeps its own repair instructions", () => {
  const message = "The record of this folder has a part that was never closed. Run amc session check";
  expect(kindOf({ message }, CLAUDE)).toBe("neverClosed");
  expect(endedBadly(view({ error: message }))).toBe("neverClosed");
  expect(read({ kind: "neverClosed" })).toContain("amc verify --repair");
});

test.each(["This file is too big.", "AMC cannot use this file.", "ZodError: invalid_type"])("a refused message gives the person their words back (%s)", why => {
  const kind = kindOf({ code: "NATIVE_INPUT_INVALID", message: why }, CLAUDE);
  expect(kind).toBe("message");
  const card = read({ kind, why });
  expect(card).toContain("AMC did not send this message.");
  expect(card.includes(why)).toBe(!why.startsWith("ZodError"));
  expect(card).toContain("Change my words");
  expect(String(failCard({ kind, why, ai: CLAUDE, text: "Keep my question" } as never))).toContain('data-act="back"');
});
