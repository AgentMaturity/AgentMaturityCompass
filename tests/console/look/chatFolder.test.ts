import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readAgents, fileReview, folderOptions, suggestions, taskSetup } from "../../../src/console/assets/chat/setup.js";
import { record } from "../../../src/console/assets/chat/record.js";
import { aiFor, lastBegun, now, opensAfter } from "../../../src/console/assets/chat/flow.js";
import { copyActs } from "../../../src/console/assets/chat/copyFolder.js";
import { use } from "../../../src/console/assets/chat/menus.js";
import { startOptions } from "../../../src/console/assets/chat/send.js";
import { allowed } from "../../../src/console/assets/chat/bar.js";
import { offersSmall, stillAsks, underField, wayMenuActs, wayWords } from "../../../src/console/assets/chat/ways.js";

beforeEach(() => { vi.stubGlobal("location", new URL("http://localhost/console/chat")); });
afterEach(() => { vi.unstubAllGlobals(); });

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

test("a new chat and its AI menu point to the same list when the agent’s AI moves", async () => {
  const { start } = await import("../../../src/console/assets/look/frame.js");
  await import("../../../src/console/assets/chat.js");
  const { render } = vi.mocked(start).mock.calls[0]![0] as unknown as { render: (state: object) => unknown };
  const { draw } = await import("../../../src/console/assets/look/parts/waysView.js");
  const addressChange = "LM Studio has a different address from the one on the list. An owner can renew the list.";
  const options = { ...can, owner: true, providers: [...can.providers, { id: "lmstudio", local: true, refused: "rules", addressChange }] };
  const state = { ...view, can: options, open: "new", times: [], chats: [], greeting: "Alex",
    agents: [{ agentId: "clinic", setupAi: { provider: "lmstudio", model: "firm" } }] };
  for (const page of [String(render(state)), String(draw({ can: options, step: "", title: "Which AI should answer?" }))]) {
    expect(page).toContain(addressChange);
    expect(page).toContain('href="./house-rules#allowed-ais"');
    expect(page).not.toContain("The rules here do not allow it");
  }
});

test.each(["the order", "this browser", "the newest chat"])("a new chat says that the AI of %s moved before a paid one answers", async from => {
  const { start } = await import("../../../src/console/assets/look/frame.js");
  await import("../../../src/console/assets/chat.js");
  const { render } = vi.mocked(start).mock.calls[0]![0] as unknown as { render: (state: object) => unknown };
  const addressChange = "LM Studio has a different address from the one on the list. An owner can renew the list.";
  const moved = { provider: "lmstudio", model: "firm" }, paid = { provider: "openrouter", model: "big" };
  const kept = { "this browser": [moved, paid], "the newest chat": [] }[from] ?? [paid];
  vi.stubGlobal("localStorage", { getItem: (key: string) => key === "amc-chat-ais" ? JSON.stringify(kept) : null });
  const shown = (offer: object) => {
    const options = { ...can, owner: true, start: { ais: from === "the order" ? [moved] : [] }, providers: [{ id: "openrouter", credential: { configured: true } }, { id: "lmstudio", local: true, ...offer }] };
    const chats = from === "the newest chat" ? [{ ...moved, taskId: "one", title: "One", agentId: "default", state: "idle", createdAt: 1, updatedAt: 1 }] : [];
    const state = { can: options, agent: "default", chats, open: "new", times: [], files: [], greeting: "Alex", agents: [], chat: null, sent: null, fail: null, folder: null, web: false };
    return String(render({ ...state, ai: aiFor(options, lastBegun(state), undefined) }));
  };
  const page = shown({ refused: "rules", addressChange });
  expect(page).toContain(`<p class="small" role="status">${addressChange} <a class="link" href="./house-rules#allowed-ais">Open House rules</a></p>`);
  expect(page).toContain("OpenRouter");
  expect(shown({})).not.toContain("Open House rules");
});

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

test("a person at this computer without an account makes no inventory request", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  try {
    expect(await readAgents({ thisComputer: true })).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

test.each(["new", "chat-two"])("a request to open %s waits for the question being sent", id => {
  const api = { state: { sent: { id: "sending" } }, set: vi.fn(), toast: vi.fn() };
  expect(opensAfter(api, id)).toBe(true);
  expect(api.set).toHaveBeenCalledWith({ wish: { after: "sending", id } });
  expect(api.toast).toHaveBeenCalledOnce();
});

test.each([{ fail: true }, { pending: true }, { sent: null }, { sent: { there: true } }])("a settled or uncertain send keeps the current chat for %j", state => {
  const api = { state: { sent: { id: "sending" }, ...state }, set: vi.fn(), toast: vi.fn() };
  expect(opensAfter(api, "new")).toBe(false);
  expect(api.set).not.toHaveBeenCalled();
});

test("the folder notice names newly found files above the folder once per list", async () => {
  const { readFolderNote } = await import("../../../src/console/assets/chat/folderNote.js");
  const mine = await import("../../../src/console/assets/mine/common.js");
  const flow = await import("../../../src/console/assets/chat/flow.js");
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { setItem: (key: string, value: string) => store.set(key, value), getItem: (key: string) => store.get(key) });
  vi.spyOn(flow, "now").mockReturnValue({ folder: true, task: {}, turns: [{ say: "Done" }] });
  const list = vi.spyOn(mine, "get");
  const read = async (trusted: boolean, state: string, name = "AGENTS.md") => {
    list.mockResolvedValueOnce({ trusted, above: [{ state, name, why: "See the file." }], files: [] });
    const draw = vi.fn();
    await readFolderNote({ state: { can: { scope: { digest: "folder" } } }, me: { userId: "one" }, set: vi.fn(), draw });
    return draw.mock.calls[0]?.[0].told.join(" ") ?? "";
  };
  try {
    expect(await read(true, "new")).toContain("AGENTS.md");
    expect(await read(true, "new")).toBe("");
    expect(await read(false, "new", "CLAUDE.md")).toContain("CLAUDE.md");
    for (const trusted of [true, false]) {
      for (const status of ["changed", "no-room"]) expect(await read(trusted, status)).toContain("See the file.");
      for (const status of ["too-long", "unreadable"]) expect(await read(trusted, status, status)).toContain("above this folder");
      expect(await read(trusted, "off")).toBe("");
      expect(await read(trusted, "counts")).toBe(trusted ? "" : "The instruction files of this folder do not count yet, so the AI did not get them.");
    }
  } finally { vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});

test("an owner can read a server list without counts and other roles ask for no list", async () => {
  const api = await import("../../../src/console/assets/api.js");
  const servers = await import("../../../src/console/assets/chat/servers.js");
  vi.stubGlobal("location", { hostname: "localhost", protocol: "http:" });
  const get = vi.spyOn(api, "apiGet").mockResolvedValue({ data: { servers: [] } });
  try {
    expect(await servers.readServers({ roles: ["OPERATOR"] })).toBeUndefined();
    expect(get).not.toHaveBeenCalled();
    expect(await servers.readServers({ userId: "person", roles: ["OWNER"] })).toEqual([]);
    expect(servers.waitingPrograms).toEqual({ look: 0, folder: 0 });
  } finally { vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});

test("both check forms leave commands with an editing warning unticked", async () => {
  const { foundForm } = await import("../../../src/console/assets/aiRules/myChecks.js");
  const { checkActs } = await import("../../../src/console/assets/changes/checks.js");
  const api = await import("../../../src/console/assets/api.js");
  const note = "It can change files that the AI did not touch.";
  const found = [{ id: "format", command: "npm run format", note }, { id: "lint", command: "npm run lint" }];
  const show = vi.fn();
  vi.spyOn(api, "apiNativeRequest").mockResolvedValue({ checks: [], found });
  try {
    await checkActs({ chat: "one", agent: "default" })["h-checks"]("", null, { show, say: vi.fn() });
    for (const view of [foundForm({ found, refused: [] }, 2), show.mock.calls[0]?.[0]]) {
      const fields = String(view).match(/<input type="checkbox"[^>]+>/g);
      expect(fields).toHaveLength(2);
      expect(fields![0]).not.toContain("checked");
      expect(fields![1]).toContain("checked");
      expect(String(view)).toContain(note);
    }
  } finally { vi.restoreAllMocks(); }
});

test("a new chat shows the two waiting counts only with Tips on", async () => {
  const api = await import("../../../src/console/assets/api.js");
  const { readServers } = await import("../../../src/console/assets/chat/servers.js");
  const { opening } = await import("../../../src/console/assets/chat/opening.js");
  const choices = await import("../../../src/console/assets/choices.js");
  vi.stubGlobal("location", { hostname: "localhost", protocol: "http:" });
  const get = vi.spyOn(api, "apiGet").mockResolvedValue({ data: { servers: [], waiting: { look: 1, folder: 2 } } });
  const tips = vi.spyOn(choices, "chosen").mockReturnValue(true);
  const person = { userId: "owner", roles: ["OWNER"] };
  const draw = () => String(opening({ sorted: true, chats: [] }));
  try {
    await readServers(person);
    expect(draw()).toContain("tool program waits for your look");
    expect(draw()).toContain("This folder names 2 new tool programs");
    tips.mockReturnValue(false);
    expect(draw()).not.toContain("tool program");
    tips.mockReturnValue(true);
    get.mockResolvedValue({ data: { servers: [] } });
    await readServers(person);
    expect(draw()).not.toContain("tool program");
  } finally { vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});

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

test.each(["verify", "archive", "release", "retire", "resume", "fork", "withdrawn"])("the chat menu checks %s again when the page reads the chat", async name => {
  const { recordActs } = await import("../../../src/console/assets/chat/record.js");
  const server = await import("../../../src/console/assets/chat/server.js");
  const task = { taskId: "a".repeat(64), sessionId: name === "retire" ? null : "chat", revision: 1, state: name === "archive" ? "closed" : name === "resume" ? "released" : "idle",
    history: { status: "authenticated" }, canResume: name === "resume", pendingLeaseRetirement: name === "retire", tools: "none" };
  const state = { chat: { task, events: [] }, chats: [task], open: task.taskId, times: [] };
  const draw = (patch: object) => Object.assign(state, patch);
  const api = { state, draw, set: draw, shut: vi.fn(), ask: vi.fn(), toast: vi.fn() };
  const send = vi.spyOn(server, "act").mockImplementation(async () => {
    state.chat = { ...state.chat, task: { ...task, revision: 3 } };
    if (name === "fork") return { state: "failed", error: "The copy could not start." };
    throw new Error("Read the current status");
  });
  try {
    const step = name === "withdrawn" ? "archive" : name;
    if (name === "withdrawn") state.chat.task.state = "closed";
    if (["verify", "archive", "retire", "fork"].includes(step)) {
      recordActs.control(step, {}, api);
      expect(api.ask).toHaveBeenCalledOnce();
      state.chat = { ...state.chat, task: { ...task, state: name === "withdrawn" ? "idle" : task.state, revision: 2 } };
      await recordActs.confirmed(step, {}, api);
    } else {
      state.chat = { ...state.chat, task: { ...task, revision: 2 } };
      await recordActs.control(step, {}, api);
    }
    if (name === "withdrawn") {
      expect(send).not.toHaveBeenCalled();
      expect(api.toast).toHaveBeenCalledWith(expect.stringContaining("Open its menu again"), { stay: true });
    } else {
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ revision: 2 }), name === "retire" ? "release" : name,
        name === "retire" ? { intent: "end-permission" } : name === "fork" ? expect.objectContaining({ whole: true }) : {});
      if (name === "fork") expect(api.ask).toHaveBeenLastCalledWith("AMC did not copy this chat", "The copy could not start.", expect.anything());
      else expect(state).toMatchObject({ stale: true, changing: false, notice: "Read the current status Refresh status before trying again." });
    }
  } finally { send.mockRestore(); }
});

test("a chat whose copy is gone stays readable with the message box closed", async () => {
  const { setupProblem } = await import("../../../src/console/assets/chat/setup.js");
  const { bar } = await import("../../../src/console/assets/chat/bar.js");
  const task = { taskId: "a".repeat(64), agentId: "clinic", provider: "stub", tools: "workspace", state: "idle", folderCopy: "tea", copyGone: true };
  const state = { ...view, chat: { task, events: [] }, open: task.taskId, chats: [task], times: [], settings: {} };
  const current = now(state);
  expect(setupProblem(current)).toContain("The copy tea is gone");
  expect(String(bar(current, false))).toContain("You can still read this chat.");
});

test.each(["helpers", "tools"])("a set-up chosen before the copy keeps its signed %s", async kind => {
  const digest = "f".repeat(64);
  const setup = { name: "Reports", fingerprint: "d".repeat(64), tools: "workspace", toolsDigest: digest,
    ...(kind === "helpers" ? { tune: { "chat.helpers": true } } : { toolNames: ["fs.read", "bash"] }) };
  const state = { ...view, folder: digest, setup, ai: null, can: { ...can, scope: { ...can.scope, digest } },
    settings: {}, open: "new", chat: null, times: [] };
  const draw = (patch: object) => Object.assign(state, patch);
  vi.stubGlobal("document", { getElementById: () => ({ focus: vi.fn() }) });
  vi.stubGlobal("history", { replaceState: vi.fn() });
  vi.stubGlobal("location", { href: "http://localhost/console/chat" });
  try {
    copyActs["copy-take"]("garden", undefined, { state, draw, set: draw, shut: vi.fn() });
    expect(state.setup).toEqual(setup);
    expect(startOptions(state)).toMatchObject({ folderCopy: "garden", toolsDigest: digest, setup: { name: "Reports", fingerprint: setup.fingerprint } });
  } finally { vi.unstubAllGlobals(); }
});

test.each(["default", "reports"])("the copy menu names the starting commit and checks the rules of %s", async agent => {
  const api = await import("../../../src/console/assets/api.js");
  vi.stubGlobal("location", { search: "?agent=" + agent });
  vi.stubGlobal("document", { querySelectorAll: () => [] });
  const show = vi.fn(), request = vi.spyOn(api, "apiNativeRequest").mockResolvedValue({ copies: [], why: null });
  try {
    await copyActs["copy-folder"](null, { closest: () => true }, { state: view, show });
    expect(request).toHaveBeenCalledWith("/api/v1/copies?" + (agent === "default" ? "" : "agentId=reports"));
    expect(String(show.mock.calls[0]![0])).toContain("The copy starts from the last commit, on a Git branch of its own. Your open changes stay in your folder.");
  } finally { request.mockRestore(); vi.unstubAllGlobals(); }
});

test.each([
  ["RUNNING", null, "AMC asks this by itself now, by your plan."],
  ["FAILED", "sealed", "It got no whole answer."],
  ["CANCELLED", "sealed", "It was stopped."],
  ["FAILED", "unconfirmed", "AMC could not confirm that the worker stopped."]
])("a scheduled chat explains the result for %s and %s", (state, teardown, text) => {
  const task = { provider: "stub", history: { status: "authenticated" }, state: state === "RUNNING" ? "running" : "closed", queue: { plan: true, state, teardown } };
  expect(String(record({ task, turns: [{}], work: true }))).toContain(text);
});

const reading = ["fs.read", "ask_user", "plan_exit"];
const scopeForChat = {
  ...can.scope, digest: "today", ways: ["plan", "read", "ask-all"], smallChanges: true,
  tools: [{ name: "fs.read", actionClass: "READ_ONLY" }, { name: "fs.write", actionClass: "WRITE_LOW" }],
  chatTools: [...reading, "fs.write"]
};
const folderChat = (more: object) => ({ task: { ...view.ai, tools: "workspace", toolsDigest: "today", sessionId: "one", state: "idle", ...more }, events: [] });

test.each([
  ["the person's selection", { settings: { toolNames: ["fs.read"] } }, true],
  ["a copy", { chat: folderChat({ toolNames: reading, forkedFrom: "earlier" }) }, true],
  ["a set-up", { setup: { name: "Reports", toolNames: ["fs.read"] } }, true],
  ["a folder with reading tools", { can: { ...can, scope: { ...scopeForChat, chatTools: reading, tools: scopeForChat.tools.slice(0, 1) } } }, true],
  ["an agent with a plan", { can: { ...can, scope: { ...scopeForChat, chatTools: reading, ways: ["ask-all"] } } }, true],
  ["a tool program", { chat: folderChat({ toolNames: reading, mcp: [{ id: "project:notes" }] }) }, false],
  ["an older list", { can: { ...can, scope: { ...scopeForChat, chatTools: reading } }, chat: folderChat({ toolsDigest: "earlier" }) }, false],
  ["a chat that can write", { chat: folderChat({ toolNames: ["fs.read", "fs.write"] }) }, false]
] as const)("the message, button and menu follow what the tools allow for %s", (_, change, reads) => {
  const state = { ...view, open: "one", times: [], can: { ...can, scope: scopeForChat }, ...change };
  const current = now(state), show = vi.fn();
  vi.stubGlobal("document", { documentElement: { dataset: { depth: "pro" } }, querySelectorAll: () => [] });
  try {
    expect(underField(current, "Reports")).toBe(reads ? "It only reads in Reports and changes nothing." : "It may use Reports, and asks before it changes something.");
    expect(wayWords(current)).toBe(reads ? "Only read" : "Ask as usual");
    expect(stillAsks(current)).toBe(reads ? "This chat can only read, so it cannot change files." : "It still asks you before each change.");
    if (current.task) expect(offersSmall(current)).toBe(!reads);
    wayMenuActs.way(null, null, { state, show });
    const menu = String(show.mock.calls[0]![0]);
    expect(menu).toContain("Only read");
    expect(menu.includes("Ask as usual")).toBe(!reads);
    expect(menu.includes("Small changes without a question")).toBe(!reads);
    expect(menu).toContain("Ask before everything");
  } finally { vi.unstubAllGlobals(); }
});

test("Shift+Tab goes through the ways that a reading chat can use", async () => {
  vi.stubGlobal("document", { documentElement: { dataset: { depth: "pro" } }, getElementById: () => null });
  const state = { ...view, open: "one", times: [], can: { ...can, scope: scopeForChat }, chat: folderChat({ toolNames: reading }) };
  const api = { state, draw: (change: object) => Object.assign(state, change), shut: vi.fn(), say: vi.fn() };
  try {
    for (const name of ["Plan first", "Ask always", "Only read", "Plan first"]) {
      await wayMenuActs["next-way"](null, null, api);
      expect(wayWords(now(state))).toBe(name);
    }
  } finally { vi.unstubAllGlobals(); }
});
