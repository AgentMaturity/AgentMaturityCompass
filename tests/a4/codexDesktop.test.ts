import { afterEach, expect, test, vi } from "vitest";
import { userInfo } from "node:os";
import { existsSync } from "node:fs";
import { audioCleanup, audioWorkspace } from "../fixtures/nativeSignedAudio.js";
import { codexTrialTransport } from "../../src/llm/providers/codexApp.js";
import { CODEX_REQUEST, CODEX_MODEL } from "../../src/llm/providers/codexTrialAdapter.js";

const fixture = vi.hoisted(() => ({
  path: "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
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
    if (file === "/usr/bin/codesign" && args.includes(fixture.path)) return Promise.resolve({ stdout: "", stderr: "" });
    if (file !== fixture.path) throw new Error("Unexpected program");
    if (args.join(" ") === "login status") return Promise.resolve({ stdout: "", stderr: "Logged in using ChatGPT\n" });
    return run(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], options);
  } });
  return { ...child, execFile };
});

afterEach(async () => { vi.unstubAllEnvs(); await audioCleanup(); });

test("the installed app receives the reviewed bytes once on stdin with supported non-interactive flags", async () => {
  vi.stubEnv("HOME", userInfo().homedir);
  const request = { url: CODEX_REQUEST, headers: {}, method: "POST" as const,
    body: Buffer.from(JSON.stringify({ model: CODEX_MODEL, stream: true, stream_options: { include_usage: true },
      messages: [{ role: "system", content: "Return only text." }, { role: "user", content: "Café ☕, line 1\nLine 2" }] })) };
  const send = codexTrialTransport(audioWorkspace());
  const res = await send(request);
  const read = [];
  for await (const chunk of res.body) read.push(chunk);
  expect(Buffer.concat(read)).toEqual(request.body);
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
