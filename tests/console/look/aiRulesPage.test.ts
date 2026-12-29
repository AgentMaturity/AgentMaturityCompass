import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { acts } from "../../../src/console/assets/aiRules/acts.js";
import { ownYesQuestion } from "../../../src/console/assets/aiRules/ownYes.js";
import { commandsForm, review, view } from "../../../src/console/assets/aiRules/view.js";
import { folderOptions } from "../../../src/console/assets/chat/setup.js";
import { view as home } from "../../../src/console/assets/home/view.js";
import { view as houseView } from "../../../src/console/assets/houseRules/view.js";
import { rules as part } from "../../../src/console/assets/preferences/parts/rules.js";
import { data, screen } from "./selfBrowser.js";

beforeEach(() => { vi.stubGlobal("location", new URL("http://localhost/console/ai-rules")); });
afterEach(() => { vi.unstubAllGlobals(); });

const digest = "a".repeat(64), names = ["Read files", "Change files", "Run commands", "Open web pages", "Ask helpers", "Use tool programs"];
const off = { state: "off", refusal: null, rules: null as object | null, about: ["Commands run inside a fence.", "These never run: sudo."], oneYes: false, lookFirst: false, ownYes: { on: false, refusal: null as string | null, ask: false } };
const rules = { problem: null, digest, privateChats: true, commands: off, closed: null as object | null,
  rows: names.map((title, i) => ({ id: String(i), title, on: i < 2, sentence: i === 5 ? "No. No tool program is connected." : `Sentence ${i}.`,
    action: i === 5 ? { page: "integrations", label: "Connections" } : i === 2 ? null : { names: [`tool-${i}`], on: i > 1 } })),
  tools: [{ name: "fs.read", label: "Read files", kind: "Reading", on: true, now: "Yes, without a question.", action: { names: ["fs.read"], on: false }, why: null, details: ["Closed: **/.env."] },
    { name: "notes_<b>find</b>", label: "notes_<b>find</b>", kind: "Reading", on: true, now: "Only tried out in this folder, also after a yes.", action: { page: "integrations", label: "Change this in Connections" }, why: null, details: ["Why: <script>x</script>"] }] };
const me = (role: string) => ({ userId: "u1", username: "mia", roles: [role], nativeCsrfToken: "t" });
const draw = (state: object) => String(view({ me: me("OWNER"), rules, message: "", ...state }));

test("the rules link back to the chat and its agent only when a chat sent the person here", () => {
  expect(draw({})).not.toContain("Back to the chat");
  vi.stubGlobal("location", { search: "?agent=writer&chat=notes%26more&other=one" });
  try {
    const page = draw({});
    expect(page).toContain('href="./chat?agent=writer&amp;chat=notes%26more"');
    expect(page).toContain("Back to the chat");
  } finally { vi.unstubAllGlobals(); }
});

test("six rows stand in the simple view, and the table of all tools under Pro", () => {
  const page = draw({}), [simple, pro] = [page.slice(0, page.indexOf('<div class="pro">')), page.slice(page.indexOf('<div class="pro">'))];
  for (const name of names) expect(simple).toContain(`<h2>${name}</h2>`);
  expect(simple).not.toContain("All tools");
  expect(simple.match(/data-act="switch"/g)).toHaveLength(4);
  for (const words of ["All tools", "Closed: **/.env.", "Private chats: allowed", digest, "amc tools list", "Claude Code, Gemini CLI, pi and DeepSeek Harness"]) expect(pro).toContain(words);
});

test("words of a server or a file are text, and nobody but an owner sees a switch", () => {
  expect(draw({})).toContain("notes_&lt;b&gt;find&lt;/b&gt;");
  expect(draw({})).not.toMatch(/<b>|<script>/);
  expect(String(review({ words: ["<i>one</i>"], weaker: ["<i>two</i>"], also: ["<i>three</i>"] }, { names: ["ls"], on: true }))).not.toContain("<i>");
  const reader = draw({ me: me("VIEWER") });
  expect(reader).not.toContain('data-act="switch"');
  expect(reader).toContain("Only an owner can change them.");
  expect(reader).toContain('href="./integrations"');
  expect(draw({ rules: { ...rules, problem: "Somebody changed the list.", rows: [], tools: [] } })).toContain('role="alert">Somebody changed the list.');
  expect(draw({ rules: null })).toContain("AMC could not read the rules now.");
});

test("commands have a form of their own: what they reach, and a tick for the own yes that is off at first", () => {
  const row = { id: "commands", title: "Run commands", on: false, sentence: "No. Commands are off in this folder.", action: { commands: true, label: "Let agents run commands" } };
  expect(draw({ rules: { ...rules, rows: [row] } })).toMatch(/data-act="commands"[^>]*><span>Let agents run commands<\/span>/);
  expect(draw({ me: me("VIEWER"), rules: { ...rules, rows: [row] } })).not.toContain('data-act="commands"');
  const form = String(commandsForm(off));
  for (const words of ["Commands run inside a fence.", "These never run: sudo.", "My own yes is enough to run a command", 'data-act="askCommands"']) expect(form).toContain(words);
  expect(form).not.toMatch(/checked/);
  expect(form).toContain("Let it look around without asking");
  // For the first time, in the ordinary folder of one person: one press leads to the paper that names both.
  const first = String(commandsForm({ ...off, lookFirst: true }));
  for (const name of ["ownYes", "looking"]) expect(first).toMatch(new RegExp(`name="${name}" value="1" checked`));
  const refused = { ...off, ownYes: { refusal: "Two people work here, so two have to say yes." } }, two = String(commandsForm(refused));
  expect([two.includes('type="checkbox"'), two.includes("Two people work here, so two have to say yes.")]).toEqual([false, true]);
  expect(String(commandsForm({ ...refused, oneYes: true })), "one yes is enough here already, so only the looking around is left to choose").toMatch(/name="looking"/);
  const later = (own: object) => draw({ rules: { ...rules, rows: [{ ...row, on: true }], commands: { ...off, state: "on", ownYes: { ...off.ownYes, ...own } } } });
  expect(later({ on: true })).toContain("Ask two people again");
  expect(later({})).toContain("Make my own yes enough");
  expect(later({ refusal: "Two people work here." })).not.toMatch(/own yes enough|two people again/i);
});

test("which commands: Never stands in the simple view, only these commands and patterns by hand under Pro", () => {
  const lists = { never: [{ entry: "^git\\s+push(\\s|$)", words: "git push" }], byHand: ["^<b>"], always: ["npm run <i>x</i>"], skip: ["npm test"], asks: null as string | null, looking: ["ls", "pwd"], starts: ["npm test"], exact: ["git status"], notes: ["These rules do not hold in an open terminal."] };
  const page = (role: string, more: object = {}) => draw({ me: me(role), rules: { ...rules, rows: [{ id: "commands", title: "Run commands", on: true, sentence: "Yes.", action: null }], commands: { ...off, state: "on", rules: { ...lists, ...more } } } });
  const owner = page("OWNER"), which = owner.slice(owner.indexOf('id="which-commands"')), simple = which.slice(0, which.indexOf('<div class="pro">'));
  for (const words of ["Never runs", ">git push</code>", "<h3>Always asks</h3>", "npm run &lt;i&gt;x&lt;/i&gt;</code>", "<h3>Runs without a question</h3>", "Agents may look around without a question, for example with ls, pwd.", "data-val='{\"looking\":true}'", "1 more rule was written by hand.", "Only 2 kinds of commands may run here.", "It does not see what a script does inside.", "open terminal"]) expect(simple).toContain(words);
  expect(simple).not.toContain("^&lt;b&gt;");
  for (const words of ["^&lt;b&gt;", ">npm test</code>", "git status (exactly)"]) expect(which).toContain(words);
  expect(which.match(/>Remove</g)).toHaveLength(6);
  expect(page("VIEWER")).not.toMatch(/data-act="addRule"|>Remove<|"looking"/);
  expect(draw({ list: "always", rules: { ...rules, rows: [{ id: "commands", title: "Run commands", on: true, sentence: "Yes.", action: null }], commands: { ...off, state: "on", rules: lists } } })).toContain('<option value="always" selected>Always asks</option>');
  const asks = page("OWNER", { asks: "Two people have to say yes to a command here, so a rule cannot take the question away.", looking: [] });
  for (const words of ["so a rule cannot take the question away.", "Would run without a question, and asks for now"]) expect(asks).toContain(words);
  expect(asks).not.toMatch(/<option value="skip">|"looking"/);
});

test("which sites: the names stand as text with a way to remove each, and the ones for searching stand under Pro", () => {
  const row = { id: "web", title: "Open web pages", on: false, sentence: "No.", action: null };
  const page = (sites: object | null, more: object = {}) => { const all = draw({ rules: { ...rules, rows: [row], sites }, ...more }); return all.includes('id="which-sites"') ? all.slice(all.indexOf('id="which-sites"'), all.indexOf("</details>", all.indexOf('id="which-sites"'))) : ""; };
  const some = page({ pages: ["docs.python.org", "<b>x</b>"], search: ["search.example.org"], broad: ["api.example.org"] }), simple = some.slice(0, some.indexOf('<div class="pro">'));
  for (const words of ["Name of the site", "<h3>Agents may open</h3>", "docs.python.org</code>", "&lt;b&gt;x&lt;/b&gt;", 'aria-label="Remove: docs.python.org"', "&quot;for&quot;:&quot;pages&quot;"]) expect(simple).toContain(words);
  for (const words of ["search.example.org", "api.example.org", "<b>"]) expect(simple).not.toContain(words);
  for (const words of ["Agents may search with", "Here a name also opens every site below it."]) expect(some).toContain(words);
  expect(page({ pages: [], search: [], broad: [] })).toContain("No site is on the list, so nothing opens.");
  expect([page(null), page({ pages: [], search: [], broad: [] }, { me: me("VIEWER") })]).toEqual(["", ""]);
  const reader = page({ pages: ["docs.python.org"], search: [], broad: [] }, { me: me("VIEWER") });
  expect([reader.includes("docs.python.org</code>"), /addSite|>Remove</.test(reader)]).toEqual([true, false]);
  expect(String(review({ words: ["One."], weaker: [], also: [] }, { site: { name: "docs.python.org", on: true, for: "pages" } }))).toContain("Open this site for agents?");
});

test("would this run: everybody has the field, and the answer stands beside the words as text", () => {
  expect(draw({ me: me("VIEWER") })).toMatch(/<h2 id="try-title">Would this run\?<\/h2>[\s\S]*data-act="tryIt"/);
  const tried = { text: "<b>x</b>", kind: "file", rows: [{ what: "Read this file", is: "yes", sentence: "It runs without a question." }, { what: "Change this file", is: "asks", sentence: "It asks first." }], roles: ["OWNER", "APPROVER"] };
  const page = draw({ tried, agents: [{ id: "default" }, { id: "writer" }], agent: "writer" });
  for (const words of ["&lt;b&gt;x&lt;/b&gt;", "<dt>Read this file</dt><dd><strong>Yes.</strong>", "<strong>It asks first.</strong>", '<p class="pro">These roles can say yes:', '<option value="writer" selected>']) expect(page).toContain(words);
  expect(draw({ tried: { why: "Shorten <i>this</i>." } })).toContain("Shorten &lt;i&gt;this&lt;/i&gt;.");
  expect(draw({ agents: [{ id: "default" }] })).not.toContain("try-agent");
});

test("earlier rules: owners and auditors read them under Pro, and only an owner puts one back", () => {
  const earlier = [{ digest, at: 1_766_000_000_000, who: "a<b>na", words: ["Switched off: List files."], why: "This list counts now." }, { digest: "b".repeat(64), at: null, who: null, words: ["The list before these changes."], why: null }];
  const page = (role: string, more: object = {}) => { const all = draw({ me: me(role), earlier, ...more }), at = all.indexOf("Earlier rules"); expect(at === -1 || at > all.indexOf('<div class="pro">')).toBe(true); return at === -1 ? "" : all.slice(at); };
  const owner = page("OWNER");
  for (const words of ["a&lt;b&gt;na", "Switched off: List files.", "This list counts now.", 'aria-label="Put this one back: The list before these changes."']) expect(owner).toContain(words);
  expect(owner.match(/>Put this one back</g)).toHaveLength(1);
  expect(page("AUDITOR")).toContain("Switched off: List files.");
  expect(page("AUDITOR")).not.toContain(">Put this one back<");
  expect(page("VIEWER")).toBe("");
  expect(page("OWNER", { earlier: null })).toContain("AMC could not read the earlier rules.");
  expect(page("OWNER", { earlier: [] })).toContain("Nobody has changed these rules yet.");
});

test("House rules and Home ask an owner whether it should be two people again", () => {
  const house = { approvals: { state: "signed", kinds: {}, askTwoAgain: ["commands"] } }, words = "Your own yes is enough to run a command here. Should it be two again?";
  expect(String(ownYesQuestion(["commands"]))).toContain(words);
  expect(String(ownYesQuestion(["commands", "web"]))).toContain("Your own yes is enough to run a command and to open web pages here.");
  const pages = (role: string, askTwoAgain: string[]) => [houseView, home].map((draws) => String(draws({ me: me(role), id: "default", page: "home", now: 1, house: { approvals: { ...house.approvals, askTwoAgain } }, kill: { active: false, kills: [], unverifiable: 0 } })).includes(words));
  expect(pages("OWNER", ["commands"])).toEqual([true, true]);
  expect(pages("OWNER", [])).toEqual([false, false]);
  expect(pages("VIEWER", ["commands"])).toEqual([false, false]);
});

test("a chat without commands shows the way to switch them on", () => {
  const can = (tools: string[]) => ({ scope: { ready: true, digest, tools: tools.map((name) => ({ name })) }, limits: { maxSteps: 5, turnTimeoutMs: 60_000 } });
  const options = (tools: string[]) => String(folderOptions({ can: can(tools), ai: null, task: null, files: [] }));
  expect(options(["fs.read"])).toContain('Commands are off in this folder. <a class="link" href="./ai-rules">Switch them on</a>');
  expect(options(["fs.read", "bash"])).not.toContain("Commands are off");
});

test("Settings shows the same six sentences with the way to the page", () => {
  const lines = part.lines(rules);
  expect(lines.map(({ title }) => title)).toEqual(["What an AI may do", ...names]);
  expect(String(lines[0]!.control)).toContain('href="./ai-rules"');
  expect(part.lines(null)[0]!.text).toBe("AMC could not read the rules now.");
  expect(part.lines(undefined)[0]!.text).toBe("Loading…");
});

const waits = { digest, words: ["Switched on: Ask helpers."], weaker: ["Agents may use one more tool: Ask helpers.", "A second point."], also: ["One open question ends."] };
screen("ai-rules", ".i-rows", () => {
  let signed = false, asked = false;
  return { instead(path, method) {
    if (path === "/api/v1/policy/ai-rules/try") return data({ kind: "command", rows: [{ what: "Run this command", is: "never", sentence: "A rule says never: git push." }], roles: [] });
    if (path !== "/api/v1/policy/ai-rules") return false;
    if (method === "GET") return data(signed ? { ...rules, rows: rules.rows.map((row) => row.id === "4" ? { ...row, on: true, sentence: "Yes, now.", action: { names: ["tool-4"], on: false } } : row) } : rules);
    const first = !signed && !asked;
    asked = !asked;
    if (first) return data({ signed: false, ...waits });
    signed = true;
    return { status: 201, body: { ok: true, data: { signed: true, ...waits, eventId: "e", listDigest: digest } } };
  } };
}, async ({ page }) => {
  expect(await page.locator(".i-row").count()).toBe(6);
  await page.getByLabel("A command, a file or a web address").fill("git push");
  await page.getByRole("button", { name: "Look", exact: true }).click();
  await page.locator("#main").getByText("Never. A rule says never: git push.").waitFor();
  await page.getByRole("button", { name: "Switch on: Ask helpers" }).click();
  await page.getByText("One open question ends.").waitFor();
  const request = page.waitForRequest((one) => one.method() === "POST" && one.url().endsWith("/policy/ai-rules"));
  for (const box of await page.getByRole("checkbox", { name: "Yes, allow this" }).all()) await box.check();
  await page.getByRole("button", { name: "Sign this change" }).click();
  expect((await request).postDataJSON()).toEqual({ change: { names: ["tool-4"], on: true }, approve: digest, confirmed: waits.weaker });
  await page.locator("#main").getByText("AMC signed the change.").waitFor();
  await page.getByText("Yes, now.").waitFor();
}, async (page) => { await page.locator(".i-row").first().waitFor(); });

test("would this run: the answer of AMC reaches the page together with the words that were asked", async () => {
  const answer = { kind: "command", rows: [{ what: "Run this command", is: "never", sentence: "A rule says never: git push." }], roles: [] }, sent: unknown[] = [];
  vi.stubGlobal("window", { location: { pathname: "/console/ai-rules" }, dispatchEvent: () => true });
  vi.stubGlobal("document", { cookie: "", documentElement: { dataset: { depth: "simple" } } });
  vi.stubGlobal("FormData", class { get(name: string) { return { text: " git push ", agent: "writer" }[name]; } });
  vi.stubGlobal("fetch", async (url: string, { body }: { body: string }) => { sent.push(String(url), JSON.parse(body)); return Response.json({ ok: true, data: answer }); });
  try {
    let drawn = {};
    await acts.tryIt("", {}, { state: {}, set() {}, draw(next: object) { drawn = next; } });
    expect(drawn).not.toHaveProperty("tried.why");
    expect(sent).toEqual([expect.stringMatching(/\/policy\/ai-rules\/try$/), { text: "git push" }]);
    expect(draw(drawn)).toContain("<strong>Never.</strong> A rule says never: git push.");
  } finally { vi.unstubAllGlobals(); }
});

test("the acts are the two steps of a change", () => { expect(Object.keys(acts)).toEqual(["switch", "commands", "askCommands", "addRule", "sentences", "askSentences", "bring", "readBring", "askBring",
    "tryIt", "closeName", "addReach", "addFolder", "addPort", "checkForm", "askCheck", "findChecks", "askFound", "setNumbers", "addName", "addWatch", "addSite", "week", "sign"]); });

test("secret files: which names are closed, one more, and whether commands keep to them", () => {
  const files = { usual: [".env", "*.key"], open: 2, own: ["<i>a</i>.csv"], byHand: ["./b/**"], differ: true, commands: "open", notes: ["Commands can still read them."] };
  const page = (more: object, role = "OWNER") => { const all = draw({ me: me(role), rules: { ...rules, closed: { ...files, ...more }, rows: [{ id: "read", title: "Read files", on: true, sentence: "Yes.", action: null }] } }); return all.slice(all.indexOf('id="which-closed"'), all.indexOf("All tools")); };
  const owner = page({});
  for (const words of ["2 usual names of files", "2 usual names are open here.", "Close them<", "do not all close the same names", "Make them the same", 'data-act="closeName"', "&lt;i&gt;a&lt;/i&gt;.csv", "Open again", "./b/**", "Commands can still read them.", "Close them for commands too"]) expect(owner).toContain(words);
  expect(owner).not.toContain("<i>");
  expect(page({ commands: "cannot", open: 1, differ: false })).not.toMatch(/for commands too|Let commands open|Make them the same|names are open/);
  expect(page({ commands: "closed" })).toContain("Let commands open them");
  expect(page({}, "VIEWER")).not.toMatch(/data-act=|<form/);
  expect(String(review({ words: ["x"], weaker: [], also: [] }, { closed: { name: "a.csv", on: true } }))).toContain("Close these files?");
  expect(String(review({ words: ["x"], weaker: [], also: [] }, { closed: { commands: false } }))).toContain("Open these files again?");
});

test("the looking choice explains when the owner's tick is needed", () => {
  const choose = String(commandsForm(off));
  expect(choose).toMatch(/name="ownYes".*name="looking".*This needs the tick above\./s);
  const fixed = { ...off, ownYes: { refusal: "The number of people is fixed." } };
  expect(String(commandsForm(fixed))).not.toContain('name="looking"');
  const single = String(commandsForm({ ...fixed, oneYes: true }));
  expect(single).toContain('name="looking"');
  expect(single).not.toMatch(/name="ownYes"|This needs the tick above/);
});

test.each([
  { oneYes: false, tick: false, sends: false },
  { oneYes: false, tick: true, sends: true },
  { oneYes: true, tick: false, sends: true }
])("the looking form checks the owner's tick before opening the paper ($oneYes, $tick)", async ({ oneYes, tick, sends }) => {
  const owner = me("OWNER"), sent: unknown[] = [], toast = vi.fn(), show = vi.fn();
  vi.stubGlobal("window", { location: { pathname: "/console/ai-rules" }, dispatchEvent: () => true });
  vi.stubGlobal("document", { cookie: "", documentElement: { dataset: { depth: "simple" } } });
  vi.stubGlobal("FormData", class {
    has(name: string) { return name === "looking" || (name === "ownYes" && tick); }
    getAll() { return []; }
  });
  vi.stubGlobal("fetch", async (url: string, { body }: { body?: string }) => {
    if (String(url).endsWith("/auth/me")) return Response.json(owner);
    sent.push(String(url), JSON.parse(body!));
    return Response.json({ ok: true, data: { ...waits, signed: false } });
  });
  try {
    await acts.askCommands("", { elements: oneYes ? {} : { ownYes: {} } }, { me: owner, state: {}, set() {}, toast, show });
    if (!sends) {
      expect(toast).toHaveBeenCalledWith(expect.stringContaining("needs your own yes"));
      expect(sent).toEqual([]);
      expect(show).not.toHaveBeenCalled();
    } else {
      expect(sent).toEqual([expect.stringMatching(/\/policy\/ai-rules$/), { change: { commands: true, ownYes: tick, ownYesWeb: false, looking: true, sets: [] } }]);
      expect(show).toHaveBeenCalledWith(expect.anything(), { label: "Read what changes", look: "ask" });
    }
  } finally { vi.unstubAllGlobals(); }
});

test("the search paper asks for permission to search the web", () => {
  const page = String(review({ words: ["Allow api.openai.com"], weaker: [], also: [] }, { pages: "api.openai.com", search: true, ownYesWeb: false }));
  expect(page).toContain("Let agents search the web?");
  expect(page).not.toContain("Open web pages here?");
});

test.each([true, false])("the checks page links back only with a chat address (%s)", linked => {
  const chat = "d".repeat(64);
  vi.stubGlobal("location", { search: linked ? "?chat=" + chat + "&agent=desk" : "?agent=desk", hash: "#checks" });
  try {
    const page = draw({});
    expect(page.includes("Back to the chat")).toBe(linked);
    if (linked) expect(page).toContain("./chat?agent=desk&amp;chat=" + chat);
  } finally { vi.unstubAllGlobals(); }
});

test("More folders says when a chat can read there and what commands can reach", () => {
  const rows = [{ ...rules.rows[0], id: "read" }], folders = { open: [{ agent: "default", path: "/notes" }] };
  const words = "A folder counts for new chats, or after “Go on under the new rules”. Commands do not reach it.";
  const page = draw({ rules: { ...rules, rows, folders: { open: [] } } });
  expect(page).toContain(words);
  const viewer = draw({ me: me("VIEWER"), rules: { ...rules, rows, folders } });
  expect(viewer).toContain(words);
  expect(viewer).not.toContain('data-act="addFolder"');
  expect(draw({ rules: { ...rules, rows } })).not.toContain(words);
});

test("a link from chat opens Values for commands in Simple", () => {
  const rows = [{ ...rules.rows[2], id: "commands", on: true }];
  const page = () => draw({ rules: { ...rules, rows, commands: { ...off, state: "on" }, limits: { names: [] } } });
  try {
    vi.stubGlobal("location", { hash: "#names", search: "?chat=first" });
    expect(page()).toContain('<details class="i-which" id="which-names" open><summary>Values for commands</summary>');
    expect(page()).toContain("Back to the chat");
    for (const location of [{ hash: "#other" }, undefined]) {
      vi.stubGlobal("location", location);
      expect(page()).toContain('<details class="i-which pro" id="which-names">');
    }
  } finally { vi.unstubAllGlobals(); }
});

test("More folders shows the owner which agent may read each folder", () => {
  const rows = [{ ...rules.rows[0], id: "read" }], folders = { open: [{ agent: "desk", path: "/notes" }] };
  const page = draw({ agents: [{ id: "default" }, { id: "desk" }], rules: { ...rules, rows, folders } });
  expect(page).toContain("For the agent desk. Only for reading.");
  expect(page).toContain('aria-label="Close: /notes, for the agent desk"');
  expect(page).toContain('<option value="desk">desk</option>');
});
