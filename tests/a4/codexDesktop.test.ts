import { afterEach, expect, test, vi } from "vitest";
import { userInfo } from "node:os";
import { existsSync } from "node:fs";
import { audioCleanup, audioWorkspace } from "../fixtures/nativeSignedAudio.js";
import { codexStation, codexTrialTransport } from "../../src/llm/providers/codexApp.js";
import { CODEX_REQUEST, CODEX_MODEL } from "../../src/llm/providers/codexTrialAdapter.js";

const fixture = vi.hoisted(() => ({
  path: "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
  failAfterText: false,
  reply: false,
  login: "plan",
  launch: vi.fn()
}));
vi.mock("../../src/llm/providers/desktopRuntime.js", () => ({ bundledMacResources: () => "/test/Contents/Resources" }));
vi.mock("node:fs", async original => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, lstatSync: (path: string, ...args: []) => path === fixture.path ? { isFile: () => true } : fs.lstatSync(path, ...args) };
});
vi.mock("node:child_process", async original => {
  const child = await original<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const run = promisify(child.execFile);
  // Never start Codex in the unit suite. Exercise a real child's stdin, stdout, exit and working directory.
  const execFile = Object.assign(vi.fn(), { [promisify.custom]: (file: string, args: string[], options: import("node:child_process").ExecFileOptions) => {
    fixture.launch(file, args, options);
    if (file === "/usr/bin/codesign" && args.includes(fixture.path))
      return fixture.login === "code" ? Promise.reject(new Error("local diagnostic")) : Promise.resolve({ stdout: "", stderr: "" });
    if (file !== fixture.path) throw new Error("Unexpected program");
    if (args.join(" ") === "login status") {
      if (fixture.login === "signed-out" || fixture.login === "failed") return Promise.reject(Object.assign(new Error("local diagnostic"),
        { code: 1, stdout: "", stderr: fixture.login === "failed" ? "Logged in using ChatGPT" : "Not logged in\n" }));
      if (fixture.login === "empty") return Promise.resolve({ stdout: "", stderr: "" });
      if (fixture.login === "unknown") return Promise.resolve({ stdout: "local diagnostic", stderr: "" });
      if (fixture.login === "slow") return Promise.reject(Object.assign(new Error("local diagnostic"), { killed: true }));
      if (fixture.login === "key") return Promise.resolve({ stdout: "Logged in using an API key", stderr: "" });
      return Promise.resolve({ stdout: "", stderr: "Logged in using ChatGPT\n" });
    }
    const program = fixture.failAfterText || fixture.reply ? `
      process.stdin.resume();
      process.stdin.on('end', () => {
        for (const item of [
          { type: "thread.started", thread_id: "mock" }, { type: "turn.started" },
          { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "Review A.", phase: "final_answer" } },
          { type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 4 } }
        ]) console.log(JSON.stringify(item));
        if (${fixture.failAfterText}) {
          console.error("private diagnostic in the child");
          process.exitCode = 7;
        }
      });` : "process.stdin.pipe(process.stdout)";
    return run(process.execPath, ["-e", program], options);
  } });
  return { ...child, execFile };
});

afterEach(async () => {
  fixture.failAfterText = false;
  fixture.reply = false;
  fixture.login = "plan";
  fixture.launch.mockClear();
  vi.unstubAllEnvs();
  await audioCleanup();
});

function reviewedExample() {
  return { url: CODEX_REQUEST, headers: {}, method: "POST" as const,
    body: Buffer.from(JSON.stringify({ model: CODEX_MODEL, stream: true, stream_options: { include_usage: true },
      messages: [{ role: "system", content: "Return only text." }, { role: "user", content: "Café ☕, line 1\nLine 2" }] })) };
}

test.each([
  ["slow", /too long to check Codex/],
  ["key", /sign in with ChatGPT/],
  ["signed-out", /sign in with ChatGPT/],
  ["unknown", /couldn’t confirm your ChatGPT plan/],
  ["empty", /couldn’t confirm your ChatGPT plan/],
  ["code", /couldn’t verify the installed Codex app/],
  ["failed", /couldn’t confirm your ChatGPT plan/]
] as const)("an unconfirmed Codex plan stops before sending and explains why (%s)", async (login, explanation) => {
  vi.stubEnv("HOME", userInfo().homedir);
  fixture.login = login;
  const request = reviewedExample();
  const send = codexTrialTransport(audioWorkspace());
  await expect(send(request)).rejects.toThrow(explanation);
  await expect(send(request)).rejects.toThrow(/new reviewed/);
  expect(fixture.launch.mock.calls.map(call => call[1][0])).toEqual(login === "code" ? ["--verify"] : ["--verify", "login"]);
});

test.each([false, true])("the installed app gets one reviewed input and only a successful exit counts (failure %s)", async fail => {
  vi.stubEnv("HOME", userInfo().homedir);
  fixture.failAfterText = fail;
  const request = reviewedExample();
  const send = codexTrialTransport(audioWorkspace());
  if (fail) {
    const result = send(request);
    await expect(result).rejects.toThrow(/^Codex could not finish\. Check your sign-in and plan usage\. Review before sending again\.$/);
  } else {
    const res = await send(request);
    const read = [];
    for await (const chunk of res.body) read.push(chunk);
    expect(Buffer.concat(read)).toEqual(request.body);
  }
  await expect(send(request)).rejects.toThrow(/new reviewed/);
  const launches = fixture.launch.mock.calls;
  expect(launches).toHaveLength(3);
  expect(launches[0]?.[0]).toBe("/usr/bin/codesign");
  expect(launches[1]?.[1]).toEqual(["login", "status"]);
  const [file, args, options] = launches[2]!;
  expect(file).toBe(fixture.path);
  expect(args).toEqual(["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--ignore-user-config",
    ...["apps", "plugins", "remote_plugin", "hooks", "memories", "shell_snapshot", "shell_tool", "unified_exec", "multi_agent"]
      .flatMap(name => ["--disable", name]),
    "--enable", "skip_host_skill_discovery", "-c", "suppress_unstable_features_warning=true", "-c", 'web_search="disabled"',
    "-c", "project_doc_max_bytes=0", "-"]);
  expect(options.env).toEqual({ HOME: userInfo().homedir, PATH: "/usr/bin:/bin", LC_ALL: "C" });
  expect(options.cwd).toContain("amc-codex-");
  expect(existsSync(options.cwd)).toBe(false);
});

test("a changed review during the second Codex login check stops before a second send", async () => {
  vi.stubEnv("HOME", userInfo().homedir);
  fixture.reply = true;
  const launches = () => fixture.launch.mock.calls.map(call => call[1][0]);
  const { adapter, transport } = codexStation(audioWorkspace(), "Return only text.", ["Café ☕, line 1\nLine 2", "Next"], () => {
    if (launches().filter(name => name === "login").length === 2) throw new Error("Review changed.");
  });
  const first = reviewedExample();
  const response = await transport(first);
  const replies: string[] = [];
  for await (const chunk of adapter.decode(response)) if (chunk.type === "text-delta") replies.push(chunk.text);
  expect(replies).toEqual(["Review A."]);
  const second = JSON.parse(first.body.toString());
  second.messages.push({ role: "assistant", content: replies[0] }, { role: "user", content: "Next" });
  await expect(transport({ ...first, body: Buffer.from(JSON.stringify(second)) })).rejects.toThrow("Review changed.");
  expect(launches()).toEqual(["--verify", "login", "exec", "--verify", "login"]);
});
