import { expect, test, vi } from "vitest";
import { fileReview, folderOptions, suggestions, taskSetup } from "../../../src/console/assets/chat/setup.js";
import { record } from "../../../src/console/assets/chat/record.js";
import { now } from "../../../src/console/assets/chat/flow.js";

const missing = "Workspace tools are unavailable: no signed runtime firewall policy — run: amc firewall enable";
test("a blocked folder offers owners the working rules review and tells others who can help", () => {
  const notice = (owner: boolean) => String(now({
    can: { owner, scope: { ready: false, message: missing } }, agent: "clinic", work: true, notice: missing,
    open: "new", chat: null, sent: null, times: [], fail: null
  }).notice);
  expect(notice(true)).toContain("AMC has no working rules here yet");
  expect(notice(true)).toContain('href="./agent-rules?agent=clinic"');
  expect(notice(true)).toContain('class="pro"');
  expect(notice(true)).toContain("amc firewall enable");
  expect(notice(false)).toContain("Ask an owner");
  expect(notice(false)).not.toContain("href=");
});

const can = { providers: [{ id: "stub", model: "fixed" }], scope: { ready: true, message: "WRITE_HIGH", tools: [{ name: "fs.read" }] },
  limits: { maxSteps: 256, steps: 64, turnTimeoutMs: 3600000, maxPromptBytes: 16384, maxTokens: 8192 } };
const view = { can, ai: { provider: "stub", model: null }, files: [], folder: true, agent: "clinic" };
test("simple settings name agents only when there is a choice and explain the actual limits", () => {
  const agents = [{ agentId: "clinic", agentName: "<Clinic>" }, { agentId: "notes", agentName: "Notes" }];
  const single = String(taskSetup({ ...view, agents: agents.slice(0, 1) }));
  expect(single).not.toContain('select name="agent"');
  const many = String(taskSetup({ ...view, agents }));
  expect(many).toContain('select name="agent"');
  expect(many).toContain("&lt;Clinic&gt;");
  expect(many).toContain("Read files");
  expect(many).toContain("60 minutes");
  expect(many).toMatch(/class="pro"[\s\S]+id="nativeTaskAgent"[\s\S]+id="nativeTaskProvider"[\s\S]+id="nativeTaskModel"/);
  const sheet = String(folderOptions({ ...view, task: null }));
  expect(sheet).not.toMatch(/Maximum steps|per answer/); // the box about the AI holds them
  expect(String(folderOptions({ ...view, task: { maxSteps: 64, toolsDigest: undefined } }))).toContain("Up to 64 steps per answer.");
  expect(sheet).toMatch(/class="pro"[\s\S]+Check the work with/);
  expect(sheet).not.toContain("helpers");
  expect(String(folderOptions({ ...view, task: null, tune: { "chat.helpers": true } }))).toContain("Send out helpers that read");
  expect(String(folderOptions({ ...view, task: { settings: { "chat.helpers": true } } }))).toContain("Send out helpers that read");
  vi.stubGlobal("document", { getElementById: () => null });
  const preview = String(fileReview({ ...view, typed: "Hi", files: [{ name: "a.txt", text: "Notes", bytes: 5 }] }));
  expect(preview).toContain('id="nativeTaskSubmittedText"');
  expect(preview).toMatch(/class="pro" id="nativeTaskDraftBytes"/);
  const invalid = String(fileReview({ ...view, typed: "Hi", files: [{ name: "a.txt", text: "Notes", bytes: 8 }] }));
  vi.unstubAllGlobals();
  expect(invalid).toContain("Check your files");
  expect(invalid).not.toContain("Check the input contract");
});

test("only a selected folder gets ideas for files, notes and open work", () => {
  const ideas = suggestions(true).map(String).join("");
  expect(ideas).toContain("What is in this folder?");
  expect(ideas).toContain("Summarise the newest notes");
  expect(ideas).toContain("Find what is still open");
  expect(ideas).not.toContain("Say hello");
  expect(suggestions(false).map(String).join("")).toContain("Say hello");
});


test("a request has a keyboard starting point for its decision buttons", async () => {
  const { requests } = await import("../../../src/console/assets/chat/requests.js");
  const task = { agentId: "default", taskId: "t", revision: 1,
    approvals: [{ approvalRequestId: "one", toolName: "ls", received: 0, required: 1, expiresTs: Date.now() + 60000 }] };
  expect(String(requests({ task, stale: false }))).toContain('tabindex="0"');
});

test("refresh belongs to Pro until a chat or approval status cannot be read", () => {
  const task = { tools: "workspace", agentId: "default", state: "idle", history: { status: "authenticated" } };
  const show = (stale: boolean, approvalError = "") => String(record({
    task: { ...task, approvalError }, stale, observed: Date.now(), busy: false, turns: [{}]
  }));
  const hidden = /<details class="c-work pro" id="c-record">(?:(?!<\/details>)[\s\S])*<small>Status of [^<]+<\/small>\s*<button[^>]*id="nativeTaskRefresh"/;
  expect(show(false)).toMatch(hidden);
  for (const failed of [show(true), show(false, "Unreadable")]) {
    expect(failed).not.toMatch(hidden);
    expect(failed).toMatch(/<div class="">\s*<small>Status of [^<]+<\/small>\s*<button[^>]*id="nativeTaskRefresh"/);
    expect(failed).toContain("Refresh status");
  }
});

test("folder settings distinguish reads, small changes, and operations that need other people", () => {
  for (const page of [String(taskSetup(view)), String(folderOptions({ ...view, task: null }))]) {
    expect(page).toMatch(/read and list files without asking/i);
    expect(page).toContain("your yes counts");
    expect(page).toMatch(/deleting and moving files need two other people unless House rules/i);
    expect(page).toContain('href="./ai-rules"');
  }
});

vi.mock("../../../src/console/assets/look/frame.js", async original => ({ ...await original<object>(), start: vi.fn() }));
vi.mock("../../../src/console/assets/chat/list.js", async original => ({
  ...await original<object>(), column: () => "", columnLook: () => ""
}));

const cleanup = ["The writer did not release.", "The process did not close.", "The permission remains."];
const signed = "The signed native turn ended with error; no successful task is claimed.";
const startError = "AMC could not start this chat. Check your settings and try again.";
const interrupted = "AMC stopped before the last answer was finished. It did not send your message a second time. Read the chat, then go on with your next message.";

async function folderPage(kind: string | null, patch: object = {}) {
  const { start } = await import("../../../src/console/assets/look/frame.js");
  await import("../../../src/console/assets/chat.js");
  const { render } = vi.mocked(start).mock.calls[0]![0] as unknown as { render: (state: object) => unknown };
  const repeated = kind === "restarted" ? interrupted : startError;
  const task = { ...view.ai, tools: "workspace", agentId: "clinic", sessionId: "record1", taskId: "task1", revision: 1, state: "failed",
    history: { status: "authenticated" }, verification: "not-verified", turnEndReason: "error", createdAt: 10, updatedAt: 100,
    error: [repeated, "The folder is busy.", signed, ...cleanup].join(" "), cleanup, ...patch };
  const chat = { task, events: [{ kind: "user", text: "Read this", turn: 1 }] };
  return String(render({ ...view, names: {}, agents: [], work: true, role: "VIEWER", readOnly: true,
    turns: [], times: [], chats: [task], open: task.taskId, chat, fail: kind && { kind, ai: view.ai, text: "Read this" } }));
}

const proRecord = /<div class="pro">\s*<div class="c-work" id="nativeTaskRecord"/;
test.each(["restarted", "unstarted", "unknown", "fault", null])("the folder page separates cleanup from the answer and the Pro record (%s)", async kind => {
  const page = await folderPage(kind);
  expect(page.match(/class="c-fail"/g) ?? []).toHaveLength(kind ? 1 : 0);
  expect(proRecord.test(page)).toBe(Boolean(kind));
  expect(page).toContain("amc agent-loop verify record1 --agent clinic");
  expect(page).toContain('<span class="pro">' + signed + '</span>');
  for (const line of cleanup) {
    expect(page.split(line)).toHaveLength(2);
    expect(page).toContain('<p class="c-note">' + line + '</p>');
  }
  if (kind && ["restarted", "unstarted", "unknown"].includes(kind)) {
    expect(page).toContain('<p class="c-note simple-only">The folder is busy.</p>');
    expect(page).not.toContain(kind === "restarted" ? interrupted : startError);
  }
});

test.each([
  { approvalError: "Cannot read the approval" }, { approvals: [{ approvalRequestId: "one", toolName: "ls", received: 0, required: 1, expiresTs: Date.now() + 60000 }] },
  { queue: { state: "FAILED", attempt: 1, teardown: "released" } }, { history: { status: "unavailable" } },
  { validation: { status: "failed", checks: [] } },
  ...["checks-failed", "checks-modified", "editable-check", "day-limit"].map(reason => ({ completion: { reason } }))
])("the whole record stays beside the card when it needs attention (%j)", async patch => {
  const page = await folderPage("fault", patch);
  expect(page).toContain('class="c-fail"');
  expect(page).toContain('id="nativeTaskRecord"');
  expect(page).not.toMatch(proRecord);
});

import { copyActs } from "../../../src/console/assets/chat/copyFolder.js";
import { use } from "../../../src/console/assets/chat/menus.js";
import { startOptions } from "../../../src/console/assets/chat/send.js";
import { allowed } from "../../../src/console/assets/chat/bar.js";

test.each(["folder", "none"])("choosing %s after a copy clears its name from the next message", selection => {
  const digest = "a".repeat(64);
  const state = { ...view, folder: null as string | null, ai: null, can: { ...can, scope: { ...can.scope, digest } }, settings: { maxSteps: 5 }, open: "new", chat: null, times: [] };
  const draw = (patch: object) => Object.assign(state, patch);
  const api = { state, draw, set: draw, shut: vi.fn() };
  vi.stubGlobal("document", { getElementById: () => ({ focus: vi.fn() }) });
  vi.stubGlobal("history", { replaceState: vi.fn() });
  vi.stubGlobal("location", { href: "http://localhost/console/chat" });
  try {
    copyActs["copy-take"]("garden", undefined, api);
    expect(allowed(now(state))).toMatchObject({ name: "A copy", says: "garden, a copy of the folder" });
    expect(startOptions(state)).toMatchObject({ tools: "workspace", toolsDigest: digest, folderCopy: "garden", maxSteps: 5 });
    use(selection, undefined, api);
    expect(startOptions(state)).not.toHaveProperty("folderCopy");
    expect(startOptions(state)).toMatchObject({ tools: selection === "folder" ? "workspace" : "none", maxSteps: 5 });
  } finally { vi.unstubAllGlobals(); }
});

test.each(["/every 1m status", "/every off"])("%s leaves a running list in charge of the chat", async value => {
  const { start } = await import("../../../src/console/assets/look/frame.js");
  await import("../../../src/console/assets/chat.js");
  const { acts } = vi.mocked(start).mock.calls[0]![0] as unknown as { acts: { send: (id: string, form: object, api: object) => Promise<void> } };
  const state = { ...view, open: "one", goOn: { most: 3, sent: 1 } };
  const api = { state, toast: vi.fn(), set: vi.fn() };
  vi.stubGlobal("document", { getElementById: () => ({ value, focus: vi.fn() }) });
  try {
    await acts.send("", { dataset: {} }, api);
    expect(api.toast).toHaveBeenCalledWith(expect.stringContaining("Stop going on"), { stay: true });
    expect(api.set).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});
