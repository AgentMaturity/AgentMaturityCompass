import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerAgentCommands, type AgentLoopCliIo } from "../src/cli-agent-commands.js";
import { jobPluginDraft, writeContextPlugin } from "../src/a4/adaptContextPlugin.js";
import * as profile from "../src/leases/regulatedProfile.js";
import { withShortForm } from "../src/cli-automation-commands.js";
import { exportSessionBundle } from "../src/evidence/sessionExport.js";
import { getPublicKeyHistory } from "../src/crypto/keys.js";
import { openLedger } from "../src/ledger/ledger.js";
import { sha256Hex } from "../src/utils/hash.js";
import { localVaultPassphrasePath } from "../src/vault/localPassphrase.js";
import { askFolder, lockedAskStore } from "./helpers/askFolder.js";

/** The run behind the question, replaced only where a test needs an end code that a small run cannot reach. */
const run = vi.hoisted(() => ({ ends: null as ((io: AgentLoopCliIo) => void) | null }));
vi.mock("../src/cli-agent-commands.js", async original => {
  const real = await original<typeof import("../src/cli-agent-commands.js")>();
  return { ...real, registerAgentCommands: (program: Command, io: AgentLoopCliIo): void => {
    const ends = run.ends;
    if (ends === null) { real.registerAgentCommands(program, io); return; }
    program.command("agent-loop").command("run").allowUnknownOption().allowExcessArguments().action(() => { ends(io); });
  } };
});
afterEach(() => { run.ends = null; });

const records = (folder: string): readonly string[] => {
  const ledger = openLedger(folder);
  try { return [...new Set(ledger.getAllEvents().filter(row => row.event_type === "request/header").map(row => row.session_id))]; } finally { ledger.close(); }
};

describe("amc ask", () => {
  const here = askFolder();

  function buildJob(revisionNo: number): string {
    const draft = jobPluginDraft({ workspace: here.folder, agentId: "default", projectId: "letters", revisionNo,
      job: [{ questionId: "agent", value: "Review {{letters}} " + revisionNo, source: "user", answeredAtRevision: revisionNo, dependencyDigest: "0".repeat(64) }] })!;
    writeContextPlugin(here.folder, draft);
    return draft.path;
  }

  it("a terminal session continues when a plan adds the job and changes it again", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", readFileSync(localVaultPassphrasePath(here.folder), "utf8").trim());
    const ask = async (question: string, ...options: string[]) => {
      const program = new Command().exitOverride(), errors: string[] = [];
      registerAgentCommands(program, { log: () => undefined, error: text => { errors.push(text); }, fail: () => { throw new Error(errors.join("\n")); } });
      await program.parseAsync(["agent-loop", "run", "--provider", "ollama", "--model", "small", "--base-url", here.ai.url, "--tools", "none", ...options, question], { from: "user" });
      return JSON.stringify(here.ai.sent.at(-1));
    };
    here.ai.replies = ["Ready.", "First.", "Second."];
    expect(await ask("Hello", "--keep-open")).not.toContain("Review { {letters}}");
    const sessionId = records(here.folder)[0]!;
    buildJob(1);
    const first = await ask("Read this", "--session", sessionId, "--keep-open");
    expect(first.split("Review { {letters}} 1")).toHaveLength(2);
    buildJob(2);
    expect((await ask("Read that", "--session", sessionId)).split("Review { {letters}} 2")).toHaveLength(2);
    expect(records(here.folder)).toEqual([sessionId]);
  }, 90_000);

  it("a regulated question names the plan and sends nothing when its rules cannot be read", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", readFileSync(localVaultPassphrasePath(here.folder), "utf8").trim());
    writeFileSync(buildJob(1), "{}");
    vi.spyOn(profile, "regulatedLeaseProfile").mockReturnValue({ regulated: true, maxLeaseTtlMs: null, verified: true });
    const reply = await here.ask("Read this");
    expect(reply.errors).toContain("AMC cannot read the rules of this agent");
    expect(reply.errors).toContain("Job first, then Rules");
    expect(here.ai.sent).toEqual([]);
  }, 60_000);

  it("ask with a locked store can use a key from the environment", async () => {
    const credential = await lockedAskStore(here.folder);
    const stopped = await here.ask("Hello", { credential });
    expect(stopped.errors).toContain("cannot open the keys");
    expect(here.ai.sent).toEqual([]);
    vi.stubEnv(credential, "this-folder-sentinel");
    here.ai.replies = ["I heard you."];
    const answer = await here.ask("Hello", { credential });
    expect(answer.out).toBe("I heard you.\n");
    expect(answer.errors).not.toContain("sentinel");
    expect(here.ai.sent).toHaveLength(1);
  }, 60_000);

  it("prints only the answer, and says on the other output where it is recorded and how to check it", async () => {
    here.ai.replies = ["The disk is full."];
    const { out, errors, code, record } = await here.ask("What went wrong?");
    expect(out).toBe("The disk is full.\n");
    expect(code).toBe(0);
    expect(errors).toContain(`Record ${record.slice(0, 8)}, Ollama (small). Check it: amc session check ${record.slice(0, 8)}`);

    const key = getPublicKeyHistory(here.folder, "monitor").at(-1)!;
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", sha256Hex(Buffer.from(key, "utf8")));
    const said: string[] = [], failed: number[] = [], program = new Command().exitOverride();
    registerAgentCommands(program, { log: line => { said.push(line); }, error: line => { said.push(line); }, fail: () => { failed.push(1); }, exit: end => { failed.push(end); } });
    await program.parseAsync(["agent-loop", "verify", record], { from: "user" });
    expect(failed, said.join("\n")).toEqual([]);
    expect(exportSessionBundle({ workspace: here.folder, sessionId: record }).sessionId).toBe(record);
  }, 60_000);

  it("--quiet leaves the line with the record out", async () => {
    expect((await here.ask("Hello", { quiet: true })).errors).toBe("");
  }, 60_000);

  it("hands on the length of a chat answer, so a long one is not cut after 1,024 tokens", async () => {
    await here.ask("Hello");
    expect(here.ai.sent[0]!.options?.num_predict).toBeGreaterThan(1024);
  }, 60_000);

  it("leaves out what the AI says before a step, and says when a change was only played through", async () => {
    here.ai.replies = [{ tool: "fs.write", input: { path: "notes.md", content: "Hi" } }, "I saved it."];
    const { out, errors } = await here.ask("Save a note");
    expect(out).toBe("I saved it.\n");
    expect(errors).toContain("Here it may only read, so nothing was changed.");
    expect(existsSync(join(here.folder, "notes.md"))).toBe(false);
    // A program reads the same sentence, because the answer itself says that it saved something.
    here.ai.replies = [{ tool: "fs.write", input: { path: "notes.md", content: "Hi" } }, "I saved it."];
    expect(JSON.parse((await here.ask("Save a note", { json: true })).out)).toMatchObject({ answer: "I saved it.", note: expect.stringContaining("nothing was changed") });
    await here.ask("Hello", { tools: "none" });
    expect(here.ai.sent.at(-1)!.tools ?? []).toEqual([]);
  }, 60_000);

  it("goes on with an earlier question in a copy, and prints only the new answer", async () => {
    here.ai.replies = ["The disk is full."];
    const first = await here.ask("What went wrong?");
    here.ai.replies = ["Delete the old logs."];
    const second = await here.ask("How do I repair it?", { continue: true });
    expect(second.out).toBe("Delete the old logs.\n");
    expect(second.record).not.toBe(first.record);
    expect(JSON.stringify(here.ai.sent.at(-1))).toContain("What went wrong?");
    expect(here.ai.sent.at(-1)!.model).toBe("small");
    await here.ask("Say it again", { from: first.record.slice(0, 8), ai: "ollama/large" });
    expect(here.ai.sent.at(-1)!.model).toBe("large");
    expect(JSON.stringify(here.ai.sent.at(-1))).not.toContain("How do I repair it?");
  }, 90_000);

  it("goes on with a record that is still open", async () => {
    const program = new Command().exitOverride();
    registerAgentCommands(program, { log: () => undefined, error: () => undefined, fail: () => undefined });
    vi.stubEnv("AMC_VAULT_PASSPHRASE", readFileSync(localVaultPassphrasePath(here.folder), "utf8").trim());
    await program.parseAsync(["agent-loop", "run", "--provider", "ollama", "--model", "small", "--base-url", here.ai.url, "--tools", "none", "--keep-open", "The word is plum."], { from: "user" });
    await here.ask("Which word?", { continue: true });
    expect(JSON.stringify(here.ai.sent.at(-1))).toContain("The word is plum.");
  }, 60_000);

  it("--json prints one object, also for a refusal", async () => {
    here.ai.replies = ["The total is 12."];
    const good = await here.ask("What is the total?", { json: true });
    const answer = JSON.parse(good.out) as Record<string, unknown>;
    expect(Object.keys(answer)).toEqual(["answer", "ended", "exitCode", "record", "check", "ai", "usage", "note"]);
    expect(answer).toMatchObject({ answer: "The total is 12.", ended: "complete", exitCode: 0, ai: "ollama/small", note: null });
    expect(records(here.folder)).toEqual([answer.record]);
    expect(answer.check).toBe(`amc session check ${String(answer.record)}`);
    const refused = await here.ask("", { json: true });
    expect(JSON.parse(refused.out)).toMatchObject({ answer: null, exitCode: 1, record: null, check: null, refusal: "Type a question after amc ask, or send one through a pipe." });
    expect(refused.code).toBe(1);
  }, 60_000);

  it("--events passes the lines of the run on", async () => {
    const lines = (await here.ask("Hello", { events: true })).out.trim().split("\n").map(line => JSON.parse(line) as { type: string });
    expect(lines[0]!.type).toBe("system");
    expect(lines.at(-1)!.type).toBe("result");
  }, 60_000);

  it.each([false, true])("a changed record stops a question before it reaches the AI with json %s", async json => {
    here.ai.replies = ["First answer."];
    const first = await here.ask("One?");
    expect(first.code).toBe(0);
    const ledger = openLedger(here.folder);
    try {
      for (const trigger of ["protect_evidence_immutable", "no_update_evidence"]) ledger.db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
      expect(ledger.db.prepare("UPDATE evidence_events SET writer_sig = 'changed' WHERE id = (SELECT id FROM evidence_events WHERE session_id = ? AND event_type = 'user/message' ORDER BY rowid DESC LIMIT 1)").run(first.record).changes).toBe(1);
    } finally { ledger.close(); }
    const next = await here.ask("Two?", { json });
    const refusal = "The record of this folder does not check out. AMC sends nothing to an AI until that is solved. To see what is wrong and what you can do, type: amc session check";
    expect(next.code).toBe(1);
    expect(next.errors).toBe(refusal);
    if (json) expect(JSON.parse(next.out)).toMatchObject({ answer: null, record: null, exitCode: 1, refusal });
    else expect(next.out).toBe("");
    expect(here.ai.sent).toHaveLength(1);
  }, 60_000);

  it.each([
    ["AMC sent nothing to an AI.", false], ["AMC sends nothing to an AI.", false],
    ["The rule means it sent nothing.", false], ["The AI closed the connection.", true]
  ] as const)("the closing words explain %s", async (summary, unfinished) => {
    run.ends = io => {
      for (const line of [{ type: "system", sessionId: "1" }, { type: "error", summary }, { type: "result", exitCode: 1 }]) io.log(JSON.stringify(line));
      io.exit!(1);
    };
    const { errors, code } = await here.ask("Hello");
    expect(code).toBe(1);
    expect(errors.split("\n")[0]).toBe((unfinished ? "The AI did not finish this answer. " : "") + summary);
  }, 60_000);

  it("refuses at once when it knows no AI, and records nothing", async () => {
    const { errors, code } = await here.ask("Hello", { ai: "" });
    expect(errors).toBe("AMC does not know which AI to ask. See the ones you can use with: amc models list. Then name one, for example: amc ask --ai ollama/llama3.2 \"Your question\". To use the same one each time, say it once: amc models first ollama/llama3.2.");
    expect(code).toBe(1);
    expect((await here.ask("Hello", { ai: "nobody/x" })).errors).toContain("AMC does not know the AI company \"nobody\".");
    expect((await here.ask("Hello", { provider: "ollama" })).errors).toContain("amc ask --ai ollama/<model>");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("AMC_CREDENTIALS_HOME", join(here.folder, "no-keys"));
    expect((await here.ask("Hello", { ai: "anthropic/claude-x", credential: "NO_SUCH_KEY_HERE" })).errors).toContain("amc credentials set NO_SUCH_KEY_HERE");
    expect(records(here.folder)).toEqual([]);
    expect(here.ai.sent).toEqual([]);
  }, 60_000);

  it("the stand-in answers only by its name, and the last line says so", async () => {
    const { errors } = await here.ask("Hello", { provider: "stub" });
    expect(errors.trim().split("\n").at(-1)).toMatch(/^No AI wrote this answer\./);
  }, 60_000);

  it("says in plain words why no answer came, never the words of the other program", async () => {
    here.ai.replies = [{ status: 401 }];
    const { out, errors, code } = await here.ask("Hello");
    expect([out, code]).toEqual(["", 1]);
    expect(errors).toContain("The AI did not finish this answer. The AI company did not accept your key.");
    expect(errors).not.toContain("words of another program");
  }, 60_000);

  it("a limit ends the answer with its own code and the way to go on", async () => {
    here.ai.replies = [{ tool: "ls", input: { path: "." } }, "Never read."];
    const { errors, code } = await here.ask("Look", { stop: ["max-cost-usd:0.01"] });
    expect(code).toBe(4);
    expect(errors).toContain("Go on with: amc ask --continue");
  }, 60_000);

  it.each([3, 5, 6])("hands on the end code %i of the run, with its sentence", async end => {
    run.ends = io => {
      for (const line of [{ type: "system", sessionId: "1" }, { type: "result", exitCode: end, endings: [{ reason: "x" }] }]) io.log(JSON.stringify(line));
      io.exit!(end);
    };
    const { code, errors } = await here.ask("Hello");
    expect(code).toBe(end);
    expect(errors.split("\n")[0]).toMatch({ 3: /was stopped/, 5: /rule of this folder/, 6: /one of its steps/ }[end]!);
  }, 60_000);

  it("a name with an @ takes a file along only where a person typed it", async () => {
    writeFileSync(join(here.folder, "notes.md"), "The meeting is on Friday.");
    await here.ask("Read this", { pipe: "mail to @notes.md today" });
    expect(JSON.stringify(here.ai.sent[0])).not.toContain("The meeting is on Friday.");
    await here.ask("Read @notes.md", { quiet: true });
    expect(JSON.stringify(here.ai.sent[1])).toContain("The meeting is on Friday.");
  }, 60_000);

  it("--file takes a file with blanks in its name along, and ends when a file cannot go along", async () => {
    writeFileSync(join(here.folder, "my notes.md"), "The meeting is on Friday.");
    writeFileSync(join(here.folder, ".env"), "KEY=plum-secret");
    await here.ask("Read this", { file: ["my notes.md"] });
    expect(JSON.stringify(here.ai.sent[0])).toContain("The meeting is on Friday.");
    for (const file of [".env", "missing", "../outside.txt"]) {
      const { errors, code } = await here.ask("Read this", { file: [file] });
      expect(errors).toContain(`Not attached: ${file}`);
      expect(code).toBe(1);
      expect(errors).not.toContain("plum-secret");
    }
    expect(here.ai.sent).toHaveLength(1);
  }, 60_000);

  it("no output holds the passphrase of the folder", async () => {
    const passphrase = readFileSync(localVaultPassphrasePath(here.folder), "utf8").trim();
    const { out, errors } = await here.ask("Hello", { json: true });
    expect(out + errors).not.toContain(passphrase);
    expect(process.env.AMC_VAULT_PASSPHRASE).toBe("");
  }, 60_000);

  it("names the switches that do not go together", async () => {
    expect((await here.ask("Hello", { json: true, events: true })).errors).toBe("Choose one of --json and --events.");
    expect((await here.ask("Hello", { continue: true, from: "1234" })).errors).toBe("Choose one of --continue and --from.");
    expect((await here.ask("Hello", { ai: "ollama/small", model: "x" })).errors).toContain("Name the AI once");
    expect((await here.ask("Hello", { tools: "ask" })).errors).toBe("Nobody is here to say yes. Leave out --tools ask, or type the command at a terminal.");
    expect((await here.ask("Hello", { continue: true })).errors).toBe("There is no earlier question in this folder. Ask without --continue first.");
    expect(here.ai.sent).toEqual([]);
  }, 60_000);

  it("amc -p is amc ask", () => {
    expect(withShortForm(["node", "amc", "-p", "Hello", "--json"])).toEqual(["node", "amc", "ask", "Hello", "--json"]);
    expect(withShortForm(["node", "amc", "chat", "-p"])).toEqual(["node", "amc", "chat", "-p"]);
  });
});

describe("amc ask in a new folder", () => {
  const here = askFolder({ setUp: false });
  const homes: string[] = [];
  afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

  it("sets nothing up while nobody is at a terminal", async () => {
    const { errors, code } = await here.ask("Hello");
    expect(errors).toBe("AMC does not work in this folder yet. Type amc --yes here once. It makes the folder .amc with the settings, the keys and the records. Or add --set-up to this command.");
    expect(code).toBe(1);
    expect(readdirSync(here.folder)).toEqual([]);
  });

  it("tells a person where to start when the folder is read-only", async () => {
    here.person(true);
    const create = vi.spyOn(await import("../src/vault/localPassphrase.js"), "createLocalVaultPassphrase");
    for (const code of ["EACCES", "EPERM", "EROFS"]) {
      create.mockImplementationOnce(() => { throw Object.assign(new Error(code), { code }); });
      const question = here.ask("Hello");
      await expect(question).rejects.toThrow("AMC cannot write in this folder. Try again in a folder where you can save files.");
      await expect(question).rejects.not.toHaveProperty("cause");
    }
    const other = Object.assign(new Error("Disk full"), { code: "ENOSPC" });
    create.mockImplementationOnce(() => { throw other; });
    await expect(here.ask("Hello")).rejects.toBe(other);
    expect(readdirSync(here.folder)).toEqual([]);
    expect(here.ai.sent).toEqual([]);
  });

  it("sets the folder up for a person", async () => {
    here.person(true);
    here.ai.replies = ["Hello."];
    const { out, errors } = await here.ask("Hello");
    expect(errors).toContain("AMC set up this folder.");
    expect(out).toBe("Hello.\n");
    expect(existsSync(join(here.folder, ".amc"))).toBe(true);
  }, 60_000);

  /** A home folder with one folder of the person in it, and the person is there. */
  const atHome = (prefix = "amc-ask-home-"): string => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    homes.push(home); mkdirSync(join(home, "Documents"));
    vi.stubEnv("HOME", home); vi.stubEnv("AMC_HOME", undefined); vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", undefined);
    process.chdir(home); here.person(true);
    return home;
  };

  it("goes from the home folder to AMC's own folder there", async () => {
    const home = atHome("a person's home-");
    const answer = await here.ask("Hello");
    expect(answer.code, answer.errors).toBe(0);
    const path = join(home, "AMC");
    const cd = process.platform === "win32" ? `cd /d "${path}"` : `cd '${path.replace("person's", "person'\\''s")}'`;
    expect(answer.errors).toContain(`Check it: ${cd} && amc session check `);
    expect(realpathSync(process.cwd())).toBe(join(home, "AMC"));
    expect(existsSync(join(home, ".amc", "amc.config.yaml"))).toBe(false);
  }, 60_000);

  it.each([["--file", "hours.txt"], ["--file", "Documents/hours.txt:1-2"], ["--file", "my hours.txt"], ["--file", "hours(1).txt"], ["--file", "{old,new}.txt"], ["@", "hours.txt"], ["@", "Documents/"], ["@", "my hours.txt:2"]])("says at home which words take a file along, and they do (%s %s)", async (how, name) => {
    const home = atHome(), folder = name === "Documents/", quoted = (word: string) => /[ ({]/.test(word) ? `"${word}"` : word, bare = (word: string) => word.replaceAll('"', "");
    // A shell takes the quotes of --file away. In a question they stay.
    const ask = (typed: string) => how === "@" ? here.ask(`What is in @${typed}`) : here.ask("What is in it?", { file: [bare(typed)] });
    const at = folder ? "Documents" : name.replace(/:.*/, "");
    if (folder) writeFileSync(join(home, at, "hours.txt"), ""); else writeFileSync(join(home, at), "Mon 8\nTue 7\n");
    const told = await ask(quoted(name)), words = /not in your home folder itself\. Put ("[^"]+"|\S+) there and type ("[^"]+"|\S+) instead\.$/m.exec(told.errors);
    expect(told.errors).toContain("AMC works in ~/AMC here, not in your home folder itself.");
    expect(told.code).toBe(how === "@" ? 0 : 1);
    expect(words?.[1], told.errors).toBe(quoted(folder ? name : at));
    process.chdir(home); // The person does what the words say.
    renameSync(join(home, at), join(home, "AMC", at.split("/").at(-1)!));
    const done = await ask(words![2]!);
    expect(done.code, done.errors).toBe(0);
    expect(here.ai.sent.at(-1)!.messages.map(one => one.content).join("\n")).toContain(folder ? "hours.txt" : "Tue 7");
    expect(done.errors).toContain("Attached ");
    expect(done.errors).not.toMatch(/Not attached|home folder/);
  }, 60_000);

  // A terminal runs or replaces these signs between double quotes too.
  it.each(["hours$(id).txt", "hours`id`.txt", "hours!.txt"])("never puts the name %s into words to copy", async name => {
    const home = atHome();
    writeFileSync(join(home, name), "Tue 7\n");
    const told = await here.ask("What is in it?", { file: [name] });
    expect(told.errors).toMatch(/not in your home folder itself\. Put the file there and type its name with AMC\/ in front\.$/m);
    process.chdir(home);
    renameSync(join(home, name), join(home, "AMC", name));
    const done = await here.ask("What is in it?", { file: [`AMC/${name}`] });
    expect(done.code, done.errors).toBe(0);
    expect(here.ai.sent.at(-1)!.messages.map(one => one.content).join("\n")).toContain("Tue 7");
  }, 60_000);

  it.each([".env", "Documents"])("offers no other place for %s, which goes along from nowhere", async name => {
    const home = atHome();
    writeFileSync(join(home, ".env"), "KEY=1\n");
    const { errors, code } = await here.ask("Read", { file: [name] });
    expect(errors).toContain("Not attached: ");
    expect(errors).not.toContain("Put ");
    expect(code).toBe(1);
  }, 60_000);
});

describe("amc ask with a PDF", () => {
  const here = askFolder();
  it("says a file goes along only after all the files pass their checks", async () => {
    const reader = await import("../src/documents/pdfWords.js");
    vi.spyOn(reader, "readsPdfHere").mockReturnValue(true);
    const read = vi.spyOn(reader, "pdfWords").mockResolvedValue({ text: "Grüße", pages: 1, read: 1 });
    writeFileSync(join(here.folder, "report.pdf"), "%PDF-1.7\n%%EOF");
    writeFileSync(join(here.folder, "other.png"), "plain text");
    const refused = await here.ask("Read this", { image: ["report.pdf", "other.png"] });
    expect(read).toHaveBeenCalledOnce();
    expect(refused.code).toBe(1);
    expect(refused.errors).not.toContain("Attached report.pdf");
    expect(here.ai.sent).toHaveLength(0);
  });

  it("says when the words alone went with the question", async () => {
    const reader = await import("../src/documents/pdfWords.js");
    vi.spyOn(reader, "readsPdfHere").mockReturnValue(true);
    vi.spyOn(reader, "pdfWords").mockResolvedValue({ text: "Grüße", pages: 1, read: 1 });
    writeFileSync(join(here.folder, "report.pdf"), "%PDF-1.7\n%%EOF");
    const accepted = await here.ask("Read this", { file: ["report.pdf"] });
    expect(accepted.errors).toContain("Attached report.pdf. Only its words go along (1 page).");
    expect(here.ai.sent[0]?.messages.filter(message => message.role === "user" && message.content.includes("Grüße"))).toHaveLength(1);
  });
});

it.each([true, false])("ask reports a loading program and a retry only when someone reads along (%s)", async live => {
  const { AskAnswer } = await import("../src/cli/ask/askAnswer.js");
  const { LOADS_AFTER_MS } = await import("../src/llm/programAway.js");
  const write = vi.fn(), error = vi.fn(), answer = new AskAnswer({ live, write, error });
  vi.useFakeTimers();
  try {
    answer.waitsFor("ollama");
    vi.advanceTimersByTime(LOADS_AFTER_MS - 1);
    expect(error).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    answer.line(JSON.stringify({ type: "retry", decision: "retry", attempt: 1 }));
    expect(error.mock.calls.flat()).toEqual(live ? ["Waiting for the AI. Ollama may still be loading it.", "The AI gave no answer. AMC asks again, try 2."] : []);
    expect(write).not.toHaveBeenCalled();
    answer.waitsFor("ollama");
    answer.line(JSON.stringify({ type: "text_delta", text: "Here." }));
    vi.advanceTimersByTime(LOADS_AFTER_MS);
    expect(error).toHaveBeenCalledTimes(live ? 2 : 0);
  } finally { vi.useRealTimers(); }
});
