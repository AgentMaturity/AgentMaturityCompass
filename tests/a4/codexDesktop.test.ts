import { afterEach, expect, test, vi } from "vitest";
import { userInfo } from "node:os";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { audioCleanup, audioWorkspace } from "../fixtures/nativeSignedAudio.js";
import { codexConnectionIssue, codexInstalled, codexStation, codexTrialTransport } from "../../src/llm/providers/codexApp.js";
import { CODEX_REQUEST, CODEX_MODEL } from "../../src/llm/providers/codexTrialAdapter.js";

const fixture = vi.hoisted(() => ({
  path: "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
  windows: false,
  windowsPath: "C:\\Users\\Example User\\Codex Fixture\\bin\\codex.exe",
  verified: true,
  timeout: false,
  changeDuringLogin: false,
  changed: false,
  failAfterText: false,
  reply: false,
  login: "plan",
  launch: vi.fn()
}));
vi.mock("../../src/llm/providers/desktopRuntime.js", () => ({
  bundledMacResources: () => fixture.windows ? null : "/test/Contents/Resources",
  bundledWindowsRuntime: () => fixture.windows
}));
vi.mock("../../src/llm/providers/codexWindows.js", () => ({
  WINDOWS_CODEX_VERSION: "0.178.0",
  windowsCodexCandidate: () => fixture.windows ? fixture.windowsPath : null,
  checkWindowsCodex: async () => {
    if (fixture.timeout) throw new DOMException("Private local diagnostic", "TimeoutError");
    if (!fixture.verified) throw new Error("Private local diagnostic");
    return { executable: fixture.windowsPath, assertCurrent: () => {
      if (fixture.changed) throw new Error("Private local diagnostic");
    } };
  }
}));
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
    if (file !== (fixture.windows ? fixture.windowsPath : fixture.path)) throw new Error("Unexpected program");
    if (args.join(" ") === "login status") {
      if (fixture.changeDuringLogin) fixture.changed = true;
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
  fixture.windows = false;
  fixture.verified = true;
  fixture.timeout = false;
  fixture.changeDuringLogin = false;
  fixture.changed = false;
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

function windowsProfile() {
  fixture.windows = true;
  vi.stubEnv("HOME", userInfo().homedir);
  vi.stubEnv("USERPROFILE", userInfo().homedir);
  vi.stubEnv("SystemRoot", "C:\\Windows");
}

test("Windows preview uses only a checked executable and never forwards alternate settings", async () => {
  windowsProfile();
  vi.stubEnv("CODEX_HOME", "other");
  vi.stubEnv("OPENAI_API_KEY", "fictional");
  expect(codexInstalled()).toBe(true);
  expect(fixture.launch).not.toHaveBeenCalled();
  const send = codexTrialTransport(audioWorkspace());
  const request = reviewedExample();
  const response = await send(request);
  expect(response.status).toBe(200);
  await expect(send(request)).rejects.toThrow(/new reviewed/);
  const launches = fixture.launch.mock.calls;
  expect(launches.map(call => call[1][0])).toEqual(["login", "exec"]);
  for (const [path, , options] of launches) {
    expect(path).toBe(fixture.windowsPath);
    expect(options.windowsHide).toBe(true);
    expect(options.shell).not.toBe(true);
    expect(options.env.USERPROFILE).toBe(userInfo().homedir);
    expect(options.env.PATH).toBe("C:\\Windows\\System32");
    expect(options.env).not.toHaveProperty("CODEX_HOME");
    expect(options.env).not.toHaveProperty("OPENAI_API_KEY");
  }
  expect(existsSync(launches[0]![2].cwd)).toBe(false);
  expect(launches[1]![1]).toContain("--ignore-user-config");
});

test("Windows sign-in leaves unexpected files in its temporary working directory alone", async () => {
  windowsProfile();
  const work = audioWorkspace();
  for (const name of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(name, work);
  let marker = "";
  fixture.launch.mockImplementationOnce((_file, args, options) => {
    expect(args).toEqual(["login", "status"]);
    marker = join(options.cwd, "keep-me.txt");
    writeFileSync(marker, "keep this file");
  });
  expect(await codexConnectionIssue()).toBeNull();
  expect(readFileSync(marker, "utf8")).toBe("keep this file");
});

test("Windows refuses incompatible versions, changed files and other sign-in methods before sending", async () => {
  windowsProfile();
  fixture.verified = false;
  expect(await codexConnectionIssue()).toContain("0.178.0");
  expect(fixture.launch).not.toHaveBeenCalled();
  fixture.verified = true;
  fixture.login = "key";
  expect(await codexConnectionIssue()).toContain("sign in with ChatGPT");
  fixture.login = "plan";
  fixture.launch.mockClear();
  fixture.changeDuringLogin = true;
  await expect(codexTrialTransport(audioWorkspace())(reviewedExample())).rejects.toThrow(/Codex/);
  expect(fixture.launch.mock.calls.map(call => call[1][0])).toEqual(["login"]);
  vi.stubEnv("USERPROFILE", "not my profile");
  expect(codexInstalled()).toBe(false);
});

test("a Windows verification timeout offers a retry and cancellation keeps its own reason", async () => {
  windowsProfile();
  fixture.timeout = true;
  expect(await codexConnectionIssue()).toContain("too long");
  const stopped = new Error("User cancelled");
  await expect(codexConnectionIssue(AbortSignal.abort(stopped))).rejects.toBe(stopped);
  expect(fixture.launch).not.toHaveBeenCalled();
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
