/**
 * HP-30: `amc skills add-plugin --git <https url> --commit <sha>`. The real `git` runs against throwaway local
 * repositories (no network). The command line accepts only https, so a test reaches a local repository through the
 * fetch function's internal option (`localRemoteForTests`), which nothing on the command line or in the environment sets;
 * in the command tests a module wrapper maps one test https URL to the local repository. Every Git execFile call is recorded.
 */
import { execFileSync, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalize } from "../src/utils/json.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
vi.mock("../src/skills/ready/texts.js", () => ({ READY_TASKS: [] })); // the tasks that come with AMC: tests/readyTasks.test.ts

interface Spawned { readonly cmd: string; readonly args: readonly string[]; readonly options: ExecFileOptionsWithStringEncoding }
const spawn = vi.hoisted(() => ({ calls: [] as Spawned[], override: null as null | ((call: Spawned) => Spawned), localRepo: "" }));
vi.mock("node:child_process", async importOriginal => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const execFile = (cmd: string, args: readonly string[], options: ExecFileOptionsWithStringEncoding,
    callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    if (cmd !== "git") return real.execFile(cmd, args, options, callback);
    const call = { cmd, args: [...args], options };
    spawn.calls.push(call);
    const run = spawn.override?.(call) ?? call;
    return real.execFile(run.cmd, run.args, run.options, callback);
  };
  return { ...real, execFile };
});
// The command tests type one test URL; it is fetched from the local repository through the internal option.
const TEST_URL = "https://plugins.example.test/team/tools.git";
vi.mock("../src/skills/pluginGitFetch.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/skills/pluginGitFetch.js")>();
  return { ...real, withFetchedPlugin: ((source, home, workspace, use, internal) => source.url === TEST_URL
    ? real.withFetchedPlugin({ ...source, url: spawn.localRepo }, home, workspace, use, { localRemoteForTests: true })
    : real.withFetchedPlugin(source, home, workspace, use, internal)) as typeof real.withFetchedPlugin };
});

const warning = vi.hoisted(() => vi.fn());
vi.mock("../src/enforce/evidenceEmitter.js", async original => ({ ...await original<object>(), emitGuardEvent: warning }));
const { readAddress, fetchFrom } = await import("../src/skills/gitAddress.js");
const destination = vi.hoisted(() => vi.fn());
vi.mock("../src/net/outgoing.js", async original => ({ ...await original<object>(), checkWayOut: destination }));

const { checkGitPluginSource, withFetchedPlugin } = await import("../src/skills/pluginGitFetch.js");
const { registerSkillsCommands } = await import("../src/cli-skills-commands.js");
const { readSkillTrust } = await import("../src/skills/skillTrustStore.js");
const { governedSkillCatalog } = await import("../src/skills/skillTiers.js");
const { workspaceSkillRoots } = await import("../src/skills/skillTurn.js");
const { skillDiscoveryRow } = await import("../src/skills/skillEvidence.js");
const { setMode } = await import("../src/mode/mode.js");

let base: string, ws: string, amcHome: string, cwd: string, out: string[], err: string[];
const person = { answers: {} as Record<string, string>, asked: [] as string[], during: null as null | ((word: string) => void),
  check: async (_ws: string, word: string, what: string) => {
    person.asked.push(word);
    person.during?.(word);
    const answer = person.answers[word] ?? word;
    return answer === word ? null : `Not confirmed (${what}). Nothing was recorded.`;
  } };

/** git for building fixtures: no config from this machine, fixed identity. */
function fixtureGit(cwdPath: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: cwdPath, encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: base,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test",
    GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" } }).trim();
}
type Entry = string | { readonly gitlink: string } | { readonly link: string };
let repoCount = 0;
/** A bare repository with one commit holding these files; returns its folder and the commit (the tip of main). */
function repository(files: Record<string, Entry>): { readonly bare: string; readonly commit: string } {
  const work = join(base, `work-${++repoCount}`);
  mkdirSync(work, { recursive: true });
  fixtureGit(work, "init", "--quiet", "--initial-branch=main", "--template=");
  for (const [path, entry] of Object.entries(files)) {
    if (typeof entry !== "string") continue;
    mkdirSync(join(work, path, ".."), { recursive: true });
    writeFileSync(join(work, path), entry);
  }
  fixtureGit(work, "add", "-A");
  // Links and submodules go straight into the index, so they exist in the commit whatever this machine allows on disk.
  for (const [path, entry] of Object.entries(files)) {
    if (typeof entry === "string") continue;
    const info = "gitlink" in entry ? `160000,${entry.gitlink},${path}` : `120000,${hashText(work, entry.link)},${path}`;
    fixtureGit(work, "update-index", "--add", "--cacheinfo", info);
  }
  fixtureGit(work, "commit", "--quiet", "--no-gpg-sign", "-m", "plugin");
  const bare = join(base, `bare-${repoCount}.git`);
  fixtureGit(base, "clone", "--quiet", "--bare", work, bare);
  return { bare, commit: fixtureGit(work, "rev-parse", "HEAD") };
}
function hashText(work: string, text: string): string {
  writeFileSync(join(base, "blob.tmp"), text);
  return fixtureGit(work, "hash-object", "-w", join(base, "blob.tmp"));
}
const pluginFiles = (name = "tools", extra: Record<string, Entry> = {}): Record<string, Entry> => ({
  ".claude-plugin/plugin.json": JSON.stringify({ name }), "skills/fmt/SKILL.md": "---\nname: fmt\ndescription: Format code\n---\nRun the formatter.\n", ...extra });
const temps = (): string[] => existsSync(join(amcHome, "state")) ? readdirSync(join(amcHome, "state")).filter(name => name.startsWith("plugin-git-")) : [];
const gitVerbs = (): string[] => spawn.calls.map(call => call.args[call.args.findIndex((arg, i) => i % 2 === 0 && arg !== "-c")]!);

async function amc(...argv: string[]): Promise<string> {
  const program = new Command().exitOverride();
  registerSkillsCommands(program, person.check);
  out = []; err = []; process.exitCode = undefined;
  await program.parseAsync(["node", "amc", ...argv]);
  return out.join("\n");
}
const fetchLocal = <T>(repo: { bare: string; commit: string }, use: Parameters<typeof withFetchedPlugin<T>>[3], home = amcHome) =>
  withFetchedPlugin({ url: repo.bare, commit: repo.commit }, home, ws, use, { localRemoteForTests: true });

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-plugin-git-")));
  ws = join(base, "ws"); amcHome = join(base, "amc-home");
  mkdirSync(join(ws, ".git"), { recursive: true });
  vi.stubEnv("AMC_CLAUDE_HOME", join(base, "claude"));
  vi.stubEnv("AMC_HOME", amcHome);
  for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, undefined as unknown as string);
  cwd = process.cwd(); process.chdir(ws);
  spawn.calls.length = 0; spawn.override = null; spawn.localRepo = "";
  person.answers = {}; person.asked = []; person.during = null;
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { err.push(args.join(" ")); });
});
afterEach(() => { process.chdir(cwd); vi.restoreAllMocks(); vi.unstubAllEnvs(); process.exitCode = undefined; rmSync(base, { recursive: true, force: true }); });

describe("URL and commit check (before any git call)", () => {
  const SHA = "0123456789abcdef0123456789abcdef01234567";
  it.each([
    ["ssh://host/repo.git", "only https://"], ["git@host:team/repo.git", "only https://"], ["file:///tmp/repo", "only https://"],
    ["ext::sh -c touch% /tmp/pwned", "spaces, control characters"], ["ext::sh", "only https://"], ["http://host/repo.git", "only https://"],
    ["https://user@host/repo.git", "carries credentials"], ["https://user:pw@host/repo.git", "carries credentials"],
    ["https://%75@host/repo.git", "carries credentials"], ["-uhttps://host/repo.git", "starts with -"], ["--upload-pack=touch", "starts with -"],
    ["https://host/re po.git", "spaces, control characters"], ["https://host/repo.git\n", "spaces, control characters"],
    ["https://hóst/repo.git", "non-ASCII"], ["https://host/r\u0000", "control characters"], ["", "empty or longer"], [`https://h/${"a".repeat(2050)}`, "empty or longer"],
    ["https:///repo.git", "a host AMC cannot record as written"], ["https://host\\evil/repo.git", "a host AMC cannot record as written"],
    ["https://[::1/repo.git", "not a valid URL"],
    ["https://localhost/repo.git", "public"], ["https://127.0.0.1/repo.git", "public"], ["https://[::1]/repo.git", "public"]
  ])("refuses %j", (url, words) => {
    expect(() => checkGitPluginSource(url, SHA)).toThrow(words);
    expect(spawn.calls).toEqual([]);
  });

  it.each(["main", "v1.0.0", "0123456", SHA.toUpperCase(), "a".repeat(64), `${SHA}\n`])("refuses commit %j", commit => {
    expect(() => checkGitPluginSource("https://host/repo.git", commit)).toThrow("--commit needs the full 40-character lowercase commit id");
  });

  it("asks for the newest version when no commit is supplied", () => {
    expect(checkGitPluginSource("https://host.example.test/r.git")).toEqual({ url: "https://host.example.test/r.git", host: "host.example.test", commit: "" });
  });

  it("accepts an https URL and names its host", () => {
    expect(checkGitPluginSource("https://Git.Example.test:8443/team/repo.git", SHA)).toEqual({ url: "https://git.example.test:8443/team/repo.git", commit: SHA, host: "git.example.test:8443" });
  });

  it("the fetch function checks the URL itself, so no caller can pass a refused one", async () => {
    const use = vi.fn();
    await expect(withFetchedPlugin({ url: "ssh://host/repo.git", commit: SHA }, amcHome, ws, use)).rejects.toThrow("only https://");
    await expect(withFetchedPlugin({ url: "/local/repo", commit: SHA }, amcHome, ws, use)).rejects.toThrow("only https://");
    await expect(withFetchedPlugin({ url: "relative/repo", commit: SHA }, amcHome, ws, use, { localRemoteForTests: true })).rejects.toThrow("must be an absolute path");
    expect(use).not.toHaveBeenCalled();
    expect(spawn.calls).toEqual([]);
  });
});

describe("fetch from a local repository", () => {
  it.each([undefined, "main"])("resolves the newest version of %s and records its date", async ref => {
    const repo = repository(pluginFiles());
    spawn.localRepo = repo.bare;
    const from = checkGitPluginSource(TEST_URL, undefined, ref);
    expect(from.commit).toBe("");
    await withFetchedPlugin(from, amcHome, ws, async copy => {
      expect(copy.commit).toBe(repo.commit);
      expect(copy.date).toBe(new Date(fixtureGit(base, "--git-dir", repo.bare, "log", "-1", "--format=%cI")).toISOString());
    });
    expect(spawn.calls.find(call => call.args.includes("fetch"))!.args.at(-1)).toBe(ref ?? "HEAD");
  });

  it("runs each git command as built, with only the designed environment, and hands over a copy without .git", async () => {
    const repo = repository(pluginFiles());
    const tree = await fetchLocal(repo, async fetched => {
      expect(readFileSync(join(fetched.tree, "skills", "fmt", "SKILL.md"), "utf8")).toContain("Run the formatter.");
      expect(existsSync(join(fetched.tree, ".git"))).toBe(false);
      return fetched.tree;
    });
    expect(existsSync(tree)).toBe(false);
    expect(temps()).toEqual([]);
    const config = ["core.hooksPath=/dev/null", "protocol.allow=never", "protocol.file.allow=always", "core.symlinks=false", "core.fsmonitor=false",
      "submodule.recurse=false", "credential.helper=", "filter.lfs.smudge=", "filter.lfs.process=", "filter.lfs.required=false",
      "http.followRedirects=false", "transfer.fsckObjects=true", "gc.auto=0", "maintenance.auto=false"].flatMap(setting => ["-c", setting]);
    const temp = spawn.calls[0]!.options.cwd as string;
    const repoDir = join(temp, "repo");
    expect(spawn.calls.map(call => call.args)).toEqual([
      [...config, "init", "--quiet", "--template=", "--", repoDir],
      [...config, "fetch", "--quiet", "--depth=1", "--no-tags", "--no-recurse-submodules", "--", repo.bare, repo.commit],
      [...config, "rev-parse", "--verify", "--quiet", "FETCH_HEAD^{commit}"],
      [...config, "log", "-1", "--format=%cI", repo.commit, "--"],
      [...config, "ls-tree", "-r", "-l", "-z", "--full-tree", repo.commit],
      [...config, "checkout", "--quiet", "--detach", repo.commit, "--"]]);
    for (const call of spawn.calls) {
      expect(call.options).toMatchObject({ shell: false, encoding: "utf8", killSignal: "SIGKILL",
        maxBuffer: (call.args.includes("ls-tree") ? 16 : 1) * 1024 * 1024,
        timeout: call.args.includes("fetch") ? 120_000 : 30_000 });
      expect(call.options.env).toEqual({ PATH: process.env.PATH, HOME: temp, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GIT_LFS_SKIP_SMUDGE: "1", GIT_ALLOW_PROTOCOL: "file",
        GIT_NO_REPLACE_OBJECTS: "1", GIT_LITERAL_PATHSPECS: "1", GIT_PROTOCOL_FROM_USER: "0" });
    }
    expect(temp.startsWith(join(amcHome, "state", "plugin-git-"))).toBe(true);
  });

  it("checks the repository destination and passes the checked address to Git", async () => {
    const source = { url: "https://host.example.test/r.git", commit: "a".repeat(40) };
    spawn.override = call => call.args.includes("fetch") ? { ...call, cmd: process.execPath, args: ["-e", "process.exit(128)"] } : call;
    destination.mockResolvedValueOnce({ addresses: ["127.0.0.1"], decision: { allowed: false } });
    await expect(withFetchedPlugin(source, amcHome, ws, vi.fn())).rejects.toThrow(/public/);
    expect(spawn.calls.some(call => call.args.includes("fetch"))).toBe(false);
    destination.mockResolvedValueOnce({ addresses: ["8.8.8.8"], decision: { allowed: true } });
    await expect(withFetchedPlugin(source, amcHome, ws, vi.fn())).rejects.toThrow(/git fetch failed/);
    expect(spawn.calls.find(call => call.args.includes("fetch"))?.options.env).toMatchObject({
      GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.curloptResolve", GIT_CONFIG_VALUE_0: "host.example.test:443:8.8.8.8"
    });
  });

  it("the default (command line) path allows https and no other protocol", async () => {
    spawn.override = call => ({ ...call, cmd: process.execPath, args: ["-e", "process.exit(128)"] });
    await expect(withFetchedPlugin({ url: "https://host.example.test/r.git", commit: "a".repeat(40) }, amcHome, ws, vi.fn())).rejects.toThrow("git init failed (128)");
    expect(spawn.calls[0]!.args.slice(0, 6)).toEqual(["-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always"]);
    expect(spawn.calls[0]!.options.env).toMatchObject({ GIT_ALLOW_PROTOCOL: "https" });
    expect(temps()).toEqual([]);
  });

  it("nothing of the caller's environment or git configuration runs anything: ssh command, config count, exec path, fsmonitor, filters, hooks, LFS", async () => {
    const marker = join(base, "markers");
    mkdirSync(marker);
    const script = (name: string): string => {
      const path = join(base, `${name}.sh`);
      writeFileSync(path, `#!/bin/sh\ntouch '${join(marker, name)}'\ncat\n`); chmodSync(path, 0o755);
      return path;
    };
    const hooks = join(base, "hooks");
    mkdirSync(hooks);
    for (const hook of ["post-checkout", "pre-fetch", "reference-transaction", "post-index-change"]) {
      writeFileSync(join(hooks, hook), `#!/bin/sh\ntouch '${join(marker, hook)}'\n`); chmodSync(join(hooks, hook), 0o755);
    }
    const hostileConfig = `[core]\n\tfsmonitor = ${script("home-fsmonitor")}\n\thooksPath = ${hooks}\n\tsshCommand = ${script("home-ssh")}\n` +
      `[filter "evil"]\n\tsmudge = ${script("filter-smudge")}\n\tclean = ${script("filter-clean")}\n\trequired = true\n` +
      `[filter "lfs"]\n\tsmudge = ${script("lfs-smudge")}\n\tprocess = ${script("lfs-process")}\n\trequired = true\n` +
      `[protocol]\n\tallow = always\n[uploadpack]\n\tpackObjectsHook = ${script("pack-hook")}\n`;
    const home = join(base, "hostile-home");
    mkdirSync(join(home, ".config", "git"), { recursive: true });
    writeFileSync(join(home, ".gitconfig"), hostileConfig);
    writeFileSync(join(home, ".config", "git", "config"), hostileConfig);
    vi.stubEnv("HOME", home);
    vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
    vi.stubEnv("GIT_SSH_COMMAND", script("env-ssh"));
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "core.fsmonitor");
    vi.stubEnv("GIT_CONFIG_VALUE_0", script("env-fsmonitor"));
    vi.stubEnv("GIT_CONFIG_PARAMETERS", `'core.fsmonitor'='${script("env-params")}'`);
    vi.stubEnv("GIT_EXEC_PATH", join(base, "no-such-exec-path"));
    vi.stubEnv("GIT_DIR", join(base, "no-such-git-dir"));
    vi.stubEnv("GIT_TEMPLATE_DIR", join(base, "templates"));
    const lfsPointer = "version https://git-lfs.github.com/spec/v1\noid sha256:" + "4".repeat(64) + "\nsize 12\n";
    const repo = repository(pluginFiles("tools", { ".gitattributes": "* filter=evil\n*.bin filter=lfs diff=lfs merge=lfs -text\n",
      "assets/model.bin": lfsPointer, ".githooks/post-checkout": "#!/bin/sh\ntouch /tmp/never\n" }));
    const copied = await fetchLocal(repo, async fetched => ({ pointer: readFileSync(join(fetched.tree, "assets", "model.bin"), "utf8"),
      manifest: readFileSync(join(fetched.tree, ".claude-plugin", "plugin.json"), "utf8") }));
    expect(copied).toEqual({ pointer: lfsPointer, manifest: JSON.stringify({ name: "tools" }) });
    expect(readdirSync(marker)).toEqual([]);
    expect(Object.keys(spawn.calls[0]!.options.env!).filter(name => name.startsWith("GIT_") && !["GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL", "GIT_TERMINAL_PROMPT",
      "GIT_ASKPASS", "GIT_LFS_SKIP_SMUDGE", "GIT_ALLOW_PROTOCOL", "GIT_NO_REPLACE_OBJECTS", "GIT_LITERAL_PATHSPECS", "GIT_PROTOCOL_FROM_USER"].includes(name))).toEqual([]);
    expect(temps()).toEqual([]);
  });

  it("refuses a symbolic link, a submodule, more than 256 files and more than 2 MiB before checkout", async () => {
    const cases: [Record<string, Entry>, string][] = [
      [pluginFiles("tools", { "skills/fmt/link": { link: "/etc/passwd" } }), "with mode 120000"],
      [pluginFiles("tools", { vendor: { gitlink: "1".repeat(40) } }), "with mode 160000"],
      [pluginFiles("tools", Object.fromEntries(Array.from({ length: 255 }, (_, i) => [`many/f${i}.txt`, `${i}`]))), "more than 256 files"],
      [pluginFiles("tools", { "big.txt": "x".repeat(2 * 1024 * 1024 - 60) }), "larger than 2097152 bytes"]
    ];
    for (const [files, words] of cases) {
      spawn.calls.length = 0;
      const use = vi.fn();
      await expect(fetchLocal(repository(files), use)).rejects.toThrow(words);
      expect(use).not.toHaveBeenCalled();
      expect(gitVerbs()).toEqual(["init", "fetch", "rev-parse", "log", "ls-tree"]);
      expect(temps()).toEqual([]);
    }
    const atLimit = repository(pluginFiles("tools", Object.fromEntries(Array.from({ length: 254 }, (_, i) => [`many/f${i}.txt`, `${i}`]))));
    expect(await fetchLocal(atLimit, async fetched => readdirSync(join(fetched.tree, "many")).length)).toBe(254);
  });

  it("refuses a FETCH_HEAD that is not the commit asked for", async () => {
    const repo = repository(pluginFiles());
    spawn.override = call => call.args.includes("rev-parse")
      ? { ...call, cmd: process.execPath, args: ["-e", "process.stdout.write('f'.repeat(40))"] } : call;
    await expect(fetchLocal(repo, vi.fn())).rejects.toThrow(`the remote answered with commit ${"f".repeat(40)}, not ${repo.commit}; nothing was added`);
    expect(gitVerbs()).toEqual(["init", "fetch", "rev-parse"]);
    expect(temps()).toEqual([]);
  });

  it("bounds command output at 1 MiB, tree listings at 16 MiB and fetch time at two minutes", async () => {
    const repo = repository(pluginFiles());
    for (const [verb, mib] of [["init", 1], ["ls-tree", 16]] as const) {
      spawn.override = call => call.args.includes(verb)
        ? { ...call, cmd: process.execPath, args: ["-e", `process.stdout.write('x'.repeat(${mib} * 1024 * 1024 + 1))`] } : call;
      await expect(fetchLocal(repo, vi.fn())).rejects.toThrow(`git ${verb} did not finish: ERR_CHILD_PROCESS_STDIO_MAXBUFFER`);
      expect(temps()).toEqual([]);
    }
    spawn.calls.length = 0;
    spawn.override = call => call.args.includes("fetch")
      ? { cmd: "/bin/sleep", args: ["5"], options: { ...call.options, timeout: 200 } } : call;
    await expect(fetchLocal(repo, vi.fn())).rejects.toThrow(/^git fetch did not finish: .*ETIMEDOUT/);
    expect(spawn.calls.find(call => call.args.includes("fetch"))!.options).toMatchObject({ timeout: 120_000, killSignal: "SIGKILL" });
    expect(temps()).toEqual([]);
  });

  it("refuses an AMC home inside the workspace (also spelled ..x or in another case) before any git call", async () => {
    const repo = repository(pluginFiles());
    spawn.calls.length = 0;
    await expect(fetchLocal(repo, vi.fn(), join(ws, "amc-home"))).rejects.toThrow("AMC's home is inside this workspace");
    await expect(fetchLocal(repo, vi.fn(), join(ws, "..x"))).rejects.toThrow("AMC's home is inside this workspace");
    if (existsSync(join(ws.toUpperCase()))) await expect(fetchLocal(repo, vi.fn(), join(ws.toUpperCase(), "home"))).rejects.toThrow("AMC's home is inside this workspace");
    expect(spawn.calls).toEqual([]);
  });

  it("removes the temporary folder when `use` throws", async () => {
    await expect(fetchLocal(repository(pluginFiles()), async () => { throw new Error("stop"); })).rejects.toThrow("stop");
    expect(temps()).toEqual([]);
  });
});

describe("amc skills add-plugin --git", () => {
  const add = (commit: string, ...extra: string[]) => amc("skills", "add-plugin", "--git", TEST_URL, "--commit", commit, ...extra);

  it("refuses an agent's process, agent mode and a missing terminal before any git call", async () => {
    vi.stubEnv("CLAUDECODE", "1");
    await add("a".repeat(40));
    expect(err.join("\n")).toContain("this process belongs to an AI agent, and an agent can never add a plugin");
    vi.stubEnv("CLAUDECODE", undefined as unknown as string);
    setMode(ws, "agent");
    await add("a".repeat(40));
    expect(err.join("\n")).toContain("this workspace is in agent mode");
    setMode(ws, "owner");
    const program = new Command().exitOverride();
    registerSkillsCommands(program);
    await program.parseAsync(["node", "amc", "skills", "add-plugin", "--git", TEST_URL, "--commit", "a".repeat(40)]);
    expect(err.join("\n")).toContain("needs an interactive terminal with no agent marker");
    expect(spawn.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it("typing anything other than the host fetches nothing", async () => {
    spawn.localRepo = repository(pluginFiles()).bare;
    spawn.calls.length = 0;
    person.answers = { "plugins.example.test": "yes" };
    await add("a".repeat(40));
    expect(person.asked).toEqual(["plugins.example.test"]);
    expect(err.join("\n")).toContain("Not confirmed");
    expect(spawn.calls).toEqual([]);
    expect(temps()).toEqual([]);
  });

  it("adds at the commit: the record carries URL and commit, list and the discovery row show the source, a new commit needs a new review", async () => {
    const repo = repository(pluginFiles());
    spawn.localRepo = repo.bare;
    const said = await add(repo.commit);
    expect(err).toEqual([]);
    expect(person.asked).toEqual(["plugins.example.test", "add"]);
    const placed = join(amcHome, "claude-plugins", `tools-${repo.commit}`);
    expect(said).toContain(`Added plugin tools from ${TEST_URL} at ${repo.commit} at ${placed}`);
    expect(readSkillTrust()).toMatchObject({ plugins: [{ name: "tools", root: placed, source: { url: TEST_URL, commit: repo.commit } }] });
    expect(temps()).toEqual([]);
    expect(await amc("skills", "list")).toContain(`tools:fmt: not loaded (unreviewed)`);
    expect(out.join("\n")).toContain(`; fetched from ${TEST_URL} at ${repo.commit}`);
    const catalog = governedSkillCatalog(workspaceSkillRoots(ws, amcHome));
    expect((skillDiscoveryRow(catalog, "s") as { held: unknown[] }).held).toEqual([expect.objectContaining({ name: "tools:fmt", source: `${TEST_URL} at ${repo.commit}` })]);
    const digest = catalog.held[0]!.governance.treeSha256!;
    person.answers = {};
    await amc("skills", "review", "tools:fmt", "--accept", digest);
    expect(governedSkillCatalog(workspaceSkillRoots(ws, amcHome)).skills.map(skill => skill.name)).toEqual(["tools:fmt"]);
    // The same files at another commit: a new folder, so the earlier review does not carry over.
    const next = repository(pluginFiles("tools", { "README.md": "same skill, new commit\n" }));
    spawn.localRepo = next.bare;
    await add(next.commit);
    const after = governedSkillCatalog(workspaceSkillRoots(ws, amcHome));
    expect(after.held.find(skill => skill.name === "tools:fmt")?.governance.treeSha256).toBe(digest);
    expect(after.held.find(skill => skill.name === "tools:fmt")?.state).toBe("unreviewed");
    expect(after.skills).toEqual([]);
  });

  it("refuses an existing destination and an unreadable store before the add prompt, removing the temporary folder", async () => {
    const repo = repository(pluginFiles());
    spawn.localRepo = repo.bare;
    mkdirSync(join(amcHome, "claude-plugins", `tools-${repo.commit}`), { recursive: true });
    await add(repo.commit);
    expect(err.join("\n")).toContain(`a copy of tools at ${repo.commit} is already at`);
    expect(person.asked).toEqual(["plugins.example.test"]);
    expect(temps()).toEqual([]);
    rmSync(join(amcHome, "claude-plugins"), { recursive: true });
    writeFileSync(join(amcHome, "state", "skill-trust.json"), "{ not json");
    person.asked = [];
    await add(repo.commit);
    expect(err.join("\n")).toContain("The skill review store is unreadable");
    expect(person.asked).toEqual(["plugins.example.test"]);
    expect(existsSync(join(amcHome, "claude-plugins", `tools-${repo.commit}`))).toBe(false);
    expect(temps()).toEqual([]);
  });

  it("refuses a manifest changed between the read and the move, leaving no placed copy, so a retry works", async () => {
    const repo = repository(pluginFiles());
    spawn.localRepo = repo.bare;
    person.during = word => {
      if (word !== "add") return;
      const [temp] = temps();
      writeFileSync(join(amcHome, "state", temp!, "tree", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "tools", hooks: { a: 1 } }));
    };
    await add(repo.commit);
    expect(err.join("\n")).toContain("The plugin changed while it was moved into place; nothing was recorded.");
    expect(existsSync(join(amcHome, "claude-plugins", `tools-${repo.commit}`))).toBe(false);
    expect(readSkillTrust()).toMatchObject({ plugins: [] });
    expect(temps()).toEqual([]);
    person.during = null;
    await add(repo.commit);
    expect(readSkillTrust()).toMatchObject({ plugins: [{ name: "tools", source: { commit: repo.commit } }] });
  });

  it("removes the temporary folder on EOF at the prompt and on SIGINT", async () => {
    spawn.localRepo = repository(pluginFiles()).bare;
    const commit = fixtureGit(base, "--git-dir", spawn.localRepo, "rev-parse", "HEAD");
    person.answers = { add: "" };
    await add(commit);
    expect(err.join("\n")).toContain("Not confirmed");
    expect(temps()).toEqual([]);
    // A real exit skips every finally block, so the folder must already be gone when exit is called.
    let atExit: string[] | null = null;
    const exit = vi.spyOn(process, "exit").mockImplementation(((code: number) => { atExit = temps(); throw new Error(`exit ${code}`); }) as typeof process.exit);
    let seen: string[] = [];
    person.answers = {};
    person.during = word => {
      if (word !== "add") return;
      seen = temps();
      const listener = process.listeners("SIGINT").at(-1) as () => void;
      listener();
    };
    await add(commit);
    expect(seen).toHaveLength(1);
    expect(exit).toHaveBeenCalledWith(130);
    expect(atExit).toEqual([]);
    expect(temps()).toEqual([]);
    expect(readSkillTrust()).toMatchObject({ plugins: [] });
  });

  it("a bad stored URL or commit reads as corrupt", () => {
    const store = (source: unknown) => {
      mkdirSync(join(amcHome, "state"), { recursive: true });
      writeFileSync(join(amcHome, "state", "skill-trust.json"), canonicalize({ type: "amc.skill-trust", version: 1, reviews: {}, marks: {},
        plugins: [{ name: "tools", root: "/x", manifestSha256: "a".repeat(64), source, addedAt: new Date(0).toISOString() }] }));
      return readSkillTrust();
    };
    expect(store({ url: TEST_URL, commit: "b".repeat(40) })).not.toBe("corrupt");
    for (const source of [{ url: "ssh://host/r.git", commit: "b".repeat(40) }, { url: "https://user@host/r.git", commit: "b".repeat(40) },
      { url: TEST_URL, commit: "main" }, { url: TEST_URL, commit: "B".repeat(40) }, { url: TEST_URL }]) {
      expect(store(source)).toBe("corrupt");
    }
  });

  it("keeps the local-folder add, and refuses --commit without --git and a path with --git", async () => {
    const root = join(base, "local-plugin");
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "local" }));
    expect(await amc("skills", "add-plugin", root)).toContain(`Added plugin local at ${root}`);
    expect(readSkillTrust()).toMatchObject({ plugins: [{ name: "local", root }] });
    expect((readSkillTrust() as { plugins: { source?: unknown }[] }).plugins[0]!.source).toBeUndefined();
    await amc("skills", "add-plugin", root, "--commit", "a".repeat(40));
    expect(err.join("\n")).toContain("--commit goes with --git.");
    await amc("skills", "add-plugin", root, "--git", TEST_URL, "--commit", "a".repeat(40));
    expect(err.join("\n")).toContain("Give a local folder or --git, not both.");
    await amc("skills", "add-plugin");
    expect(err.join("\n")).toContain("Give a local plugin folder, or --git");
    expect(spawn.calls).toEqual([]);
  });
});

describe("the repository address on the page", () => {
  const url = "https://host.example.test/r.git";
  const privateAddress = "AMC needs a public repository address. It takes nothing from an address inside your network. Nothing was changed.";

  it("asks the company proxy to resolve the name and records who checked it", async () => {
    const proxy = "http://proxy.example.test:8080", repo = repository(pluginFiles());
    vi.stubEnv("HTTPS_PROXY", proxy);
    vi.stubEnv("https_proxy", proxy);
    destination.mockResolvedValueOnce({ addresses: [], throughProxy: true, decision: { allowed: true } });
    // Capture the HTTPS invocation, then give Git the local fixture for the transfer.
    spawn.override = call => call.args.includes("fetch") ? {
      ...call, args: call.args.map(arg => arg === url ? repo.bare : arg.replace("protocol.https.allow", "protocol.file.allow")),
      options: { ...call.options, env: { ...call.options.env, GIT_ALLOW_PROTOCOL: "file" } }
    } : call;
    expect(await fetchFrom(readAddress(url, repo.commit), ws, async fetched => fetched.commit)).toBe(repo.commit);
    const fetch = spawn.calls.find(call => call.args.includes("fetch"))!;
    expect(fetch.args).toContain(url);
    expect(fetch.options.env?.https_proxy).toBe(proxy);
    expect(fetch.options.env).not.toHaveProperty("GIT_CONFIG_KEY_0");
    expect(warning).toHaveBeenCalledWith(expect.objectContaining({ workspace: ws, moduleCode: "NETWORK",
      reason: "The proxy looked up this address. AMC did not check it.",
      meta: { host: "host.example.test", port: 443, lookedUp: "looked up by the proxy" } }));
  });

  it("names the unresolved host to Git callers and suggests checking the connection on the page", async () => {
    destination.mockResolvedValue({ addresses: [], unresolved: true, decision: { allowed: false } });
    const source = readAddress(url, "");
    await expect(withFetchedPlugin(source, amcHome, ws, vi.fn())).rejects.toThrow("git fetch failed: could not resolve host host.example.test");
    await expect(fetchFrom(source, ws, vi.fn())).rejects.toThrow("AMC does not reach this address. Check it, and check the connection of this computer and its proxy.");
    expect(gitVerbs()).not.toContain("fetch");
  });

  it.each(["10.0.0.5", "office.internal"])("explains why %s is private at entry and at fetch", async host => {
    const address = "https://" + host + "/tools.git";
    expect(() => readAddress(address, "")).toThrow(privateAddress);
    await expect(fetchFrom({ url: address, commit: "" }, ws, vi.fn())).rejects.toThrow(privateAddress);
    expect(spawn.calls).toEqual([]);
  });

  it("stops before fetching when a public name resolves inside the network", async () => {
    destination.mockResolvedValueOnce({ addresses: ["10.0.0.5"], decision: { allowed: false } });
    await expect(fetchFrom(readAddress(url, ""), ws, vi.fn())).rejects.toThrow(privateAddress);
    expect(gitVerbs()).not.toContain("fetch");
  });
});
