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
