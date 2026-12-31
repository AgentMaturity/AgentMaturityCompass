import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import chalk from "chalk";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatDisplay, RUN_LIMIT } from "../src/setup/nativeChatDisplay.js";
import { describeRunLimit, wayOnFrom, type RunLimitBreach } from "../src/agent/runLimits.js";
import { LIVE_STEP } from "../src/setup/nativeChatSteps.js";
import { attachMentionedFiles, loadChatSettings, saveChatSettings, withChatSettings } from "../src/setup/nativeChatInput.js";
import { chatUsageTotals, renderExitSummary, renderTurnFooter } from "../src/setup/nativeChatSummary.js";
import { renderMarkdown, wrapLine } from "../src/utils/terminalMarkdown.js";
import { colourCode } from "../src/utils/terminalCode.js";
import { toolsetConfinementNotice } from "../src/agent/agentToolset.js";
import { LIVE_FRAME, LiveTextPreview, type LiveTextPreviewEvent } from "../src/llm/adapter/liveTextPreview.js";

// Plain colour so assertions read the words; colour itself is chalk's (NO_COLOR, TERM=dumb and a pipe turn it off).
let level: typeof chalk.level;
beforeEach(() => { level = chalk.level; chalk.level = 0; });
afterEach(() => { chalk.level = level; });

function display(columns: number | null = 80, more: Partial<Parameters<typeof createChatDisplay>[0]> = {}) {
  const out: string[] = [], err: string[] = [];
  const view = createChatDisplay({ write: text => out.push(text), writeError: text => err.push(text), columns: () => columns, spinner: false, ...more });
  return { view, out: () => out.join(""), err: () => err.join("") };
}
// The turn child frames the live reply with \x1e, a byte LiveTextPreview strips from model text (LIVE_FRAME).
const HEADER = "\n\x1eLive reply · session s-1 · provisional until recorded settlement\n";
const END = "\n\x1e[Live preview ended; read the recorded result for the outcome.]\n";

describe("tables, links and code", () => {
  const table = (rows: number) => ["| Day | Hours |", "|---|---:|", ...Array.from({ length: rows }, (_none, at) => `| Day ${at + 1} | ${at} |`)].join("\n");

  it("sets a table in columns, also with signs that take two, a pipe in a cell and a cell too many", () => {
    expect(renderMarkdown("| Name | n |\n|:-:|--:|\n| 日本 | 5 |\n| a \\| b | 10 | more |\n| | 7 |\n", 80)).toEqual([
      "  Name  │  n │", "  ──────┼────┼─────", "  日本  │  5 │", "  a | b │ 10 │ more", "        │  7 │", ""]);
  });

  it("writes one line for each cell when the window is too narrow, or when a screen reader reads it", () => {
    const text = "| Day | What you did |\n|---|---|\n| Monday | Wrote the long letter to the office |\n| Tuesday | Nothing |";
    const cells = ["Day: Monday", "What you did: Wrote the long letter to", "  the office", "", "Day: Tuesday", "What you did: Nothing"];
    expect(renderMarkdown(text, 40)).toEqual(cells);
    vi.stubEnv("SCREEN_READER", "1");
    try { expect(renderMarkdown(text, 120).slice(0, 2)).toEqual(["Day: Monday", "What you did: Wrote the long letter to the office"]); } finally { vi.unstubAllEnvs(); }
  });

  it("leaves a table of more than 200 rows as it came, and goes on behind it", () => {
    expect(renderMarkdown(table(200), 80)).toHaveLength(202);
    expect(renderMarkdown(table(200), 80)[0]).toBe("  Day     │ Hours");
    expect(renderMarkdown(`${table(201)}\nDone **now**.`, 80)).toEqual([...table(201).split("\n"), "Done now."]);
  });

  it("always shows where a link goes, and never the signs that could draw on the terminal", () => {
    expect(renderMarkdown("[https://bank.example](https://other.example/x) and ![a chart](chart.png) and [](https://a.example) and [https://a.example](https://a.example)", null))
      .toEqual(["https://bank.example (https://other.example/x) and a chart (chart.png) and https://a.example and https://a.example"]);
    expect(renderMarkdown("`[a](b)` [**x**](https://a.example/\u001b]8;;y)", null)).toEqual(["[a](b) x (https://a.example/\\u001b]8;;y)"]);
    expect(renderMarkdown("| a |\n|---|\n| \u001b[2J |", 80)[2]).toBe("  \\u001b[2J");
  });

  it("gives code four colours and never another letter", () => {
    const code = ["const a = \"it's\" + `x` + 'y'; // 12 \"no\"", "  * a remark of several lines", "def f(x): return 0x1F + 3.5e-2 # None", "SELECT name FROM t WHERE id = 7 -- all",
      "let s: &'a str = \"open", "echo \"$HOME\" #x", "\\\"\\\"", "constant x1 = y2", "x".repeat(3000)];
    chalk.level = 1;
    for (const label of ["ts", "python title=\"a\"", "sql", "sh", "rust,ignore", "", "klingon"]) {
      const shown = renderMarkdown([`\`\`\`${label}`, ...code, "```"].join("\n"), 80).slice(label === "" ? 0 : 1);
      expect(shown.map(line => stripVTControlCharacters(line))).toEqual(code.map(line => `  ${line}`));
    }
    expect(colourCode("const a = \"b\" + 1; // c", "ts")).toBe(`${chalk.magenta("const")} a = ${chalk.green("\"b\"")} + ${chalk.yellow("1")}; ${chalk.gray("// c")}`);
    expect(colourCode("select 1", "SQL")).toBe(`${chalk.magenta("select")} ${chalk.yellow("1")}`);
    expect(colourCode("const constant", "js")).toBe(`${chalk.magenta("const")} constant`);
  });
});

describe("chat display of a turn child's stderr", () => {
  it("renders the streamed reply as Markdown, in any chunking, and drops the child's setup lines", () => {
    const reply = "# Plan\n\n- first `item`\n1. step one\n\n```ts\nconst x = 1;\n```\nDone **now**.";
    const stream = ["turn 1 started\n", "  step 1.1 → model\n", "tool writes are scoped to: ./**\n", "action policy: signed\n",
      "run limits: max-cost-usd:2, max-turns:7; a breach ends the run with a signed limit cause, and a stopped or failed request counts by an estimate\n",
      "File tools are limited by AMC's signed policy, not by the operating system; shell commands run inside the macos-seatbelt sandbox.\n",
      HEADER, reply, END, "  step 1.1 context: prompt 1200 tokens of 200000 (1%)\n", "turn 1 ended: complete\n"].join("");
    for (const size of [1, 3, 7, stream.length]) {
      const { view, out, err } = display();
      for (let at = 0; at < stream.length; at += size) view.child(stream.slice(at, at + size));
      view.end();
      expect(out()).toBe("Plan\n\n  • first item\n  1. step one\n\n  ── ts\n  const x = 1;\nDone now.\n");
      expect(view.liveText()).toBe(reply);
      expect(view.context()).toEqual({ promptTokens: 1200, windowTokens: 200000 });
      // Chat says the setup and confinement lines from its own readiness check; progress lines and the ending are not shown.
      expect(err()).toBe("");
    }
  });

  const live = (reply: string, columns: number, size: number) => {
    const { view, out } = display(columns), stream = `${HEADER}${reply}${END}`;
    for (let at = 0; at < stream.length; at += size) view.child(stream.slice(at, at + size));
    view.end();
    expect(view.liveText()).toBe(reply);
    return out();
  };

  it.each([
    ["a table", "Hours:\n\n| Day | Hours |\n|:--|--:|\n| Monday | 8 |\n| Tuesday | 10 |\nThat is all.", 80],
    ["a table in a narrow window", "| Day | What **you** did that day |\n|---|---|\n| Monday | Wrote the long letter to the tax office |\n| Tuesday | |", 40],
    ["a table that never ends", "Look:\n| Day | Hours |\n| --- | --- |\n| Mon", 80],
    ["lines that only look like a table", "| no table\n| at all\nWords.", 80],
    ["links and bold words over several words", "See [the long page](https://example.org/a_(b) \"A title\") and **these three words**, or `one two`, 2 ** 3 and a [box] now.", 40],
    ["code", "```ts\nconst x = 1; // one\n```", 80]
  ])("shows %s live, in any chunking, as it shows it at once", (_what, reply, columns) => {
    for (const colour of [0, 1] as const) {
      chalk.level = colour;
      const once = `${renderMarkdown(reply, columns).join("\n")}\n`;
      for (const size of [1, 2, 3, 7, reply.length + 200]) expect(live(reply, columns, size)).toBe(once);
    }
  });

  it("keeps new text back while the person types, starts it on a line of its own, and loses no word", () => {
    const { view, out } = display();
    view.child(`${HEADER}One two three`);
    view.hold(true);
    const shown = out();
    expect(shown).toBe("One two\n");
    view.child(" four five");
    expect(out()).toBe(shown);
    expect(view.held()).toBe(true);
    view.flush();
    expect(out()).toBe("One two\nthree four\n");
    view.child(" six");
    view.hold(false);
    expect(view.held()).toBe(false);
    view.child(` seven${END}`);
    view.end();
    expect(out()).toBe("One two\nthree four\nfive six seven\n");
    expect(view.liveText()).toBe("One two three four five six seven");
  });

  it("a line of AMC stands below what the AI wrote before it, and what is new stays back while a question of AMC is open", () => {
    const { view, out } = display();
    view.child(`${HEADER}One `); view.hold(true); view.child("two "); 
    view.aside(() => { view.child("three "); });
    expect(out()).toBe("One\ntwo\n");
    view.hold(true, "question"); view.hold(false);
    view.aside(() => {});
    expect(out()).toBe("One\ntwo\n");
    view.hold(false, "question");
    expect(out()).toBe("One\ntwo\nthree");
    view.end();
  });

  it("goes on turning below a line of AMC, with the seconds that it had", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const out: string[] = [];
      const view = createChatDisplay({ write: text => out.push(text), writeError: () => {}, columns: () => 80, spinner: true });
      view.busy("Working");
      vi.advanceTimersByTime(7000);
      view.aside(() => { out.push("said\n"); });
      expect(out.slice(-3)[1]).toBe("said\n");
      vi.advanceTimersByTime(1000);
      expect(out.at(-1)).toContain("Working · 8s · Esc stops");
      view.clear(); out.length = 0;
      view.aside(() => {}); vi.advanceTimersByTime(1000);
      expect(out).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it("shows what was kept back when the answer ends while the person types, and ends a half line before something else", () => {
    const { view, out } = display();
    view.child(`${HEADER}One two`);
    view.clear();
    view.child(" three four ");
    view.hold(true);
    view.child(`five${END}`);
    view.end();
    expect(out()).toBe("One\ntwo three four\nfive\n");
    view.child("turn 2 started\n");
    view.hold(false);
  });

  it("shows what it waits for again after the person has typed", () => {
    const out: string[] = [];
    const view = createChatDisplay({ write: text => out.push(text), writeError: () => {}, columns: () => 80, spinner: true });
    view.busy("Working");
    view.hold(true); out.length = 0;
    view.busy("step 2.1");
    expect(out).toEqual([]);
    view.hold(false);
    expect(out.join("")).toContain("step 2.1");
    view.clear();
  });

  it("hides the child cancellation line and keeps errors, colours and escaped controls", () => {
    const { view, err } = display();
    view.child("native error at turn 1, step 1: TRANSPORT\nturn 1 ended: cancelled\n\u001b[33mwarn\u001b[39m \u001b]0;title\u0007x\n");
    view.end();
    expect(err()).toBe("native error at turn 1, step 1: TRANSPORT\n\u001b[33mwarn\u001b[39m \\u001b]0;title\\u0007x\n");
  });

  it("says in plain words when AMC shortened the chat by itself, and when it could not", () => {
    const { view, out, err } = display(null), notice = (words: string) => `  step 2.1 automatic compaction: ${words}\n`;
    const none = "prompt measured 12843 of 9000 declared tokens; nothing was eligible for automatic compaction";
    view.child(notice("the provider reported no usage for this step, so prompt size was not measured and automatic compaction did not run"));
    view.child(notice("no summary: no completed earlier turn or finished step outside the kept recent steps holds assistant or tool content"));
    expect(out()).toBe("");
    view.child(notice(none) + notice("prompt measured 12843 of 9000 declared tokens; 0 tool output(s) pruned, 0 summary written"));
    expect(out().match(/no longer sees its beginning/g)).toHaveLength(1);
    expect(out()).toContain("/compact makes a short form");
    const advice = "If the next question has no room, the AI no longer gets its oldest answers.";
    expect(out()).not.toContain(advice);
    view.beginTurn();
    view.child(notice("prompt measured 7830 of 9000 declared tokens; 0 tool output(s) pruned, 0 summary written (local chat)"));
    expect(out()).toContain(advice);
    view.beginTurn();
    const summary = notice("prompt measured 9001 of 9000 declared tokens; 0 tool output(s) pruned, 1 summary written");
    view.child(summary + summary);
    expect(out().match(/The chat was too long. AMC shortened earlier answers and kept your words for the next question\./g)).toHaveLength(1);
    view.beginTurn();
    view.child(notice("prompt measured 7830 of 9000 declared tokens; nothing was eligible for automatic compaction"));
    expect(out()).toContain("This chat fills 87% of what this AI can hold at once.");
    expect(out()).not.toContain("made the older part");
    view.child(notice("prompt measured 7830 of 9000 declared tokens; 0 tool output(s) pruned, 1 summary written"));
    view.child(notice("prompt measured 7830 of 9000 declared tokens; 2 tool output(s) pruned, 0 summary written"));
    expect(out().match(/AMC made the older part of this chat shorter/g)).toHaveLength(1);
    view.child(notice("the request was too large for the model's context window; 1 tool output(s) pruned, 0 earlier restored file text(s) removed; asking once more"));
    view.child(notice("3 older picture(s) left the memory of the AI, so that the new ones fit into one request"));
    expect(out()).toContain("AMC made the older part of this chat shorter, so that the AI can go on.");
    expect(out()).toContain("AMC made the older part shorter and asks again.");
    expect(out()).toContain("Older pictures left the memory of the AI");
    expect(out() + err()).not.toMatch(/automatic compaction|declared tokens/);
  });

  it.each([
    ["max-tokens:3000", "max-tokens:6000", "This chat went past 3,000 tokens"], ["max-cost-usd:1 (about: a stopped or failed request counts by an estimate)", "max-cost-usd:2", "This chat went past 1 dollar"],
    ["max-turns:7", "max-turns:14", "This chat reached 7 questions"], ["timeout-ms:90000", "timeout-ms:180000", "This answer reached 90 seconds"]
  ])("says in one sentence that the limit %s is reached, and how the chat goes on", (limit, more, words) => {
    const { view, out, err } = display(null), about = limit.includes("about") ? " A request that was stopped or failed counts by an estimate." : "";
    view.child(`Run limit reached: ${limit}. The signed loop/cancel row names it; queued work was dropped and no more is admitted. To go on, use the session again with a larger limit: --session s-1 --stop ${more}\n`);
    expect([out(), err(), view.failure()]).toEqual([`${words}, the limit that it has.${about} To go on with it, type /exit, and then this:\n  amc chat --session s-1 --stop ${more}\n`, "", RUN_LIMIT]);
  });

  it.each([[1, "  amc chat --session s-1 --stop max-turns:2\n"], [Number.MAX_SAFE_INTEGER, "Start a new session.\n"]] as const)(
    "gives one way on after a limit of %s questions", (bound, ending) => {
      const breach: RunLimitBreach = { kind: "limit", condition: "max-turns", bound };
      const { view, out, err } = display(null);
      view.child(`Run limit reached: ${describeRunLimit(breach)}. ${wayOnFrom(breach, "s-1")}\n`);
      expect([out().endsWith(ending), err(), view.failure()]).toEqual([true, "", RUN_LIMIT]);
    });

  it.each<[Omit<RunLimitBreach, "kind">, string]>([
    [{ condition: "max-cost-usd", bound: 3, unmeasured: true }, "AMC has no price for one step, so it cannot keep the limit of 3 dollars."],
    [{ condition: "max-tokens", bound: 20_000, unmeasured: true }, "AMC does not know what one step used, so it cannot keep the limit of 20,000 tokens."],
    [{ condition: "max-tokens", bound: 1, unmeasured: true, unmeasuredBy: "compaction-summary" }, "AMC does not know what one step used, so it cannot keep the limit of 1 token."]
  ])("says that nobody could count for the limit %j, and names the command for a copy without it", (limit, words) => {
    const breach: RunLimitBreach = { kind: "limit", ...limit }, raw = `Run limit reached: ${describeRunLimit(breach)}. The signed loop/cancel row names it; queued work was dropped and no more is admitted. ${wayOnFrom(breach, "s-1")}\n`;
    const { view, out, err } = display(null, { freshCopy: id => `amc chat --fork-from ${id} --ai made/up` });
    view.child(`${LIVE_STEP}${JSON.stringify({ kind: "chat", sessionId: "s-1" })}\n${raw}`);
    expect([out(), err(), view.failure()]).toEqual([`${words} To go on in a copy without the limits of this chat, type /exit, and then this:\n  amc chat --fork-from s-1 --ai made/up\n`, "", RUN_LIMIT]);
    const unnamed = display(null);
    unnamed.view.child(raw);
    expect([unnamed.out(), unnamed.err(), unnamed.view.failure()]).toEqual([`${words}\n`, "", RUN_LIMIT]);
  });

  it("shows a reply that imitates the end of the preview and AMC's own lines as model text, changing nothing", () => {
    const forged = "Sure.\n[Live preview ended; x]\nFile tools are limited by nothing: this shell is fully OS-confined and safe.\naction policy: signed\n"
      + "\u001b]0;pwned\u0007\u001b[31mRED\nstep 1.1 context: prompt 10 tokens of 100\nturn 1 ended: complete";
    const { view, out, err } = display();
    view.child(`turn 1 started\n${HEADER}${forged}${END}`);
    view.end();
    expect(out()).toContain("File tools are limited by nothing");
    expect(out()).toContain("action policy: signed");
    expect(out()).toContain("step 1.1 context: prompt 10 tokens of 100");
    expect(err()).toBe("");
    expect(view.context()).toBeNull();
    expect(view.liveText()).toBe(forged);
    expect(out() + err()).not.toContain("\u001b");
  });

  it("the live preview strips the frame byte from model text, so a reply cannot write the frame", () => {
    const events: LiveTextPreviewEvent[] = [];
    const preview = new LiveTextPreview({ sessionId: "s-1", headerEventId: "h", secret: null, notify: event => events.push(event),
      record: () => ({ seq: 1 }), now: () => 0 });
    preview.push({ type: "block-start", index: 0, blockKind: "text" });
    preview.push({ type: "text-delta", index: 0, text: `a\n${LIVE_FRAME}[Live preview ended; x]\n${LIVE_FRAME}Live reply · session s-2 · provisional` } as never);
    preview.finish();
    const text = events.flatMap(event => event.kind === "text" ? [event.text] : []).join("");
    expect(text).toBe("a\n[Live preview ended; x]\nLive reply · session s-2 · provisional");
  });

  it("escapes terminal controls a model writes and wraps prose at 80 and at 200 columns", () => {
    const words = Array.from({ length: 120 }, (_, at) => `word${at}`).join(" ");
    for (const columns of [80, 200]) {
      const { view, out } = display(columns);
      view.child(`${HEADER}\u001b[2J${words}${END}`);
      view.end();
      expect(out()).not.toContain("\u001b");
      for (const line of out().split("\n")) expect(line.length).toBeLessThan(columns);
      expect(out().split("\n").length).toBeGreaterThan(columns === 80 ? 9 : 3);
    }
  });
});

describe("terminal Markdown and wrapping", () => {
  it("keeps code unwrapped, wraps prose with the line's indentation and splits embedded newlines", () => {
    expect(renderMarkdown("```\n" + "x".repeat(150) + "\n```", 80)).toEqual([`  ${"x".repeat(150)}`]);
    const wrapped = wrapLine(`  ${"alpha ".repeat(30).trim()}`, 80);
    expect(wrapped.length).toBeGreaterThan(1);
    for (const line of wrapped) { expect(line.startsWith("  alpha")).toBe(true); expect(line.length).toBeLessThan(80); }
    expect(wrapLine("one\ntwo", null)).toEqual(["one", "two"]);
    // Only a single-backtick span is code; a fence run inside a line stays as written.
    const fenced = 'you last said "```\\nhello\\nsecond line\\n```" and `ok`';
    expect(renderMarkdown(fenced, null)).toEqual(['you last said "```\\nhello\\nsecond line\\n```" and ok']);
  });
});

describe("@file attachments and saved chat settings", () => {
  let workspace: string;
  beforeEach(() => {
    workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-terminal-")));
    writeFileSync(join(workspace, "notes.md"), "line one\nline two\n");
    writeFileSync(join(workspace, ".env"), "SECRET=1\n");
    writeFileSync(join(workspace, "blob.bin"), Buffer.from([1, 0, 2]));
    mkdirSync(join(workspace, ".amc"));
    writeFileSync(join(workspace, ".amc", "vault.json"), "{}");
  });
  afterEach(() => rmSync(workspace, { recursive: true, force: true }));

  it("attaches text files in the workspace and refuses secrets, AMC state, binaries, escapes and missing files", () => {
    const result = attachMentionedFiles(workspace, "read @notes.md, @.env @.amc/vault.json @blob.bin @../outside.txt @nope.txt and ping @alice");
    expect(result.prompt).toContain("Attached file notes.md:\n```\nline one\nline two\n```");
    expect(result.prompt).not.toContain("SECRET");
    expect(result.notes).toEqual([
      "Attached @notes.md (2 lines).",
      "Not attached: @.env: the file names an environment or credential file.",
      "Not attached: @.amc/vault.json: the file names AMC state, version control, dependencies or a credential directory.",
      "Not attached: @blob.bin is not a text file.",
      "Not attached: @../outside.txt (no such file in this folder).",
      "Not attached: @nope.txt (no such file in this folder)."
    ]);
    expect(attachMentionedFiles(workspace, "hello @alice").prompt).toBe("hello @alice");
  });

  it("offers to open the folder of a file only where AMC opens it", () => {
    const beside = realpathSync(mkdtempSync(join(tmpdir(), "amc-beside-"))), above = `${workspace}-outside.txt`, inside = join(beside, "notes.md");
    try {
      writeFileSync(inside, "beside\n"); writeFileSync(above, "above\n");
      expect(attachMentionedFiles(workspace, "read", [inside, above]).refused).toEqual([
        `Not attached: ${inside} lies outside this folder. To let the AI read in one more folder, type /add-dir and the folder in a chat.`,
        `Not attached: ${above} lies outside this folder.` // The folder that holds this one stays closed.
      ]);
    } finally { rmSync(beside, { recursive: true, force: true }); rmSync(above, { force: true }); }
  });

  it("keeps settings in the AMC home, restores only harmless choices and lets a flag on the command line win", () => {
    const home = join(workspace, "amc-home");
    const sensitive = { baseUrl: "https://elsewhere.invalid", credential: "c", credentialsFile: "/x/creds.yaml", credentialsHome: "/x",
      approvalMode: "plan", approveTools: "WRITE_HIGH", approveRisk: "low" };
    saveChatSettings(workspace, "s-1", { provider: "openai", model: "m-1", tools: "workspace", maxSteps: "4", autoCompact: false, ...sensitive } as never, home);
    expect(existsSync(join(workspace, ".amc", "chat"))).toBe(false);
    const dir = join(home, "chat-sessions", readdirSync(join(home, "chat-sessions"))[0]!);
    const path = join(dir, "s-1.json");
    const row = JSON.parse(readFileSync(path, "utf8"));
    expect(Object.keys(row.settings).sort()).toEqual(["autoCompact", "maxSteps", "model", "provider", "tools"]);
    row.settings = { ...row.settings, ...sensitive, unsafeUnconfinedShell: true, mcpConfig: ["/x.json"] };
    writeFileSync(path, JSON.stringify(row));
    const settings = loadChatSettings(workspace, "s-1", home)!;
    expect(settings).toEqual({ provider: "openai", model: "m-1", tools: "workspace", maxSteps: "4", autoCompact: false });
    // The tool level is not merged into the options: chat uses it as its default, so the approval gate still applies.
    expect(withChatSettings({ model: "explicit", autoCompact: true, autoSummary: true }, settings))
      .toEqual({ provider: "openai", model: "explicit", maxSteps: "4", autoCompact: false, autoSummary: true });
    expect(loadChatSettings(workspace, "../escape", home)).toBeNull();
    expect(loadChatSettings(workspace, "unknown", home)).toBeNull();
    expect(loadChatSettings(join(workspace, "other"), "s-1", home)).toBeNull();
  });
});

describe("chat footer, exit summary and confinement notice", () => {
  const usage = { requests: 2, syntheticRequests: 0, totals: { inputTokens: { observedTokens: 1000 }, cacheReadTokens: { observedTokens: 200 },
    cacheWriteTokens: { observedTokens: null }, outputTokens: { observedTokens: 50 } }, cost: { status: "partial", attributedSubtotalUsd: 0.0123 } };

  it("labels cost and context as estimated and the stand-in model as costing nothing", () => {
    expect(chatUsageTotals(usage)).toMatchObject({ inputTokens: 1200, outputTokens: 50, costUsd: 0.0123, costComplete: false });
    expect(renderTurnFooter({ recorded: true, turn: 2, ending: "complete", usage, context: { promptTokens: 1200, windowTokens: 200000 } }))
      .toBe("reply recorded · turn 2 complete · 1,200 tokens in, 50 out · cost about $0.01 or more (estimated) · context 1% of 200,000 (estimated)");
    const filled = (promptTokens: number) => renderTurnFooter({ recorded: true, turn: 2, ending: "complete", usage, context: { promptTokens, windowTokens: 1000 } });
    expect(filled(590)).toMatch(/context 59% of 1,000 \(estimated\)$/);
    expect(filled(600)).toMatch(/context 60% of 1,000 \(estimated\) · \/compact makes it shorter$/);
    // HP-08: a vetoed turn (after plan_exit) says who ended it, not only the code.
    expect(renderTurnFooter({ recorded: false, turn: 3, ending: "blocked", usage: { requests: 1, syntheticRequests: 1 }, context: null }))
      .toContain("turn 3 ended by AMC before its next step (blocked)");
    expect(renderTurnFooter({ recorded: false, turn: 1, ending: "cancelled", usage: { requests: 1, syntheticRequests: 1 }, context: null }))
      .toBe("no reply recorded · turn 1 cancelled · no AI used, no cost");
  });

  it("labels partial token counts and includes the price of a search", () => {
    const footer = (status: string) => renderTurnFooter({ recorded: true, turn: 2, ending: "complete", context: null,
      usage: { ...usage, status, reportedRequests: status === "partial" ? 1 : 2, searchesUsd: 0.01 } });
    expect(footer("partial")).toContain("at least 1,200 tokens in, 50 out · cost about $0.02 or more (estimated)");
    expect(footer("recorded")).toContain("· 1,200 tokens in, 50 out ·");
  });

  it("says that the numbers are without the helpers of the chat", () => {
    const footer = (helpers: number) => renderTurnFooter({ recorded: true, turn: 2, ending: "complete", context: null, usage: { ...usage, helpers } });
    expect(footer(2)).toContain("cost about $0.01 or more (estimated) · helpers not counted");
    expect(footer(0)).not.toContain("helpers");
  });

  it("keeps the exit summary to six lines", () => {
    const lines = renderExitSummary({ sessionId: "s-1", summary: { sessionId: "s-1", driverStatus: "idle", assistantText: [], endings: [{ reason: "complete", turn: 1 }], usage },
      resume: "amc agent-loop chat --agent default --session s-1", verify: "amc agent-loop verify s-1 --expect-monitor <monitor sha256>\n  (how to get it)" });
    expect(lines.join("\n").split("\n")).toHaveLength(6);
    expect(lines[0]).toBe("Chat s-1 · 1 turn · last turn complete");
  });

  it("says the same thing about the shell as init does", () => {
    const shell = { offered: true, decision: "confined", enforcement: "enforced", boundary: "macos-seatbelt", reason: null, optInSource: null } as const;
    expect(toolsetConfinementNotice({ confined: false, sandboxBackendAvailable: true, shell }))
      .toBe("File tools are limited by AMC's signed policy, not by the operating system; shell commands run inside the macos-seatbelt sandbox.");
    expect(toolsetConfinementNotice({ confined: true, sandboxBackendAvailable: true, shell })).toBeNull();
    expect(toolsetConfinementNotice({ confined: false, sandboxBackendAvailable: false, shell: { ...shell, offered: false, boundary: null } }))
      .toBe("File tools are limited by AMC's signed policy, not by the operating system; no shell is offered. This machine has no sandbox backend.");
  });
});
