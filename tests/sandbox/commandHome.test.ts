import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { commandDownloads, emptyCommandDownloads, sizeInWords } from "../../src/sandbox/commandDownloads.js";
import { commandHomePath, withCommandHome } from "../../src/sandbox/commandHome.js";
import { fencedRun, shellFence } from "../../src/sandbox/fencedRun.js";
import { runPersonCommand, signedCommands } from "../../src/sandbox/personCommand.js";
import { pathWithin, toolHomes } from "../../src/sandbox/toolHomes.js";
import { bwrapLaunchEnv } from "../../src/sandbox/bwrapBackend.js";
import { commandFolder, madeUpFence, rowsNamed, signCommands } from "../helpers/commandFolder.js";

const at = commandFolder();
beforeEach(() => { vi.stubEnv("AMC_HOME", join(at().home, ".amc")); });
const own = (command: string, workspace = at().project) => runPersonCommand({ workspace, command, via: "terminal", person: null });
const running = (home: string): string[] => readdirSync(dirname(home)).filter(name => name.endsWith(".running"));

describe("the home folder of commands", () => {
  test("it is one folder for each workspace, closed for others, and only the commands of a person or an AI get it", async () => {
    signCommands(at());
    const { project } = at(), home = commandHomePath(project), fence = madeUpFence();
    expect(home.startsWith(realpathSync(at().home))).toBe(true);
    expect(commandHomePath(join(project, "out"))).not.toBe(home);
    await runPersonCommand({ workspace: project, command: "ls", via: "terminal", person: null, backend: fence });
    await fencedRun({ workspace: project, command: "git status", timeoutMs: 1_000, ...signedCommands(project), agentId: "default", backend: fence, onEgress: () => undefined });
    expect(fence.asked.map(({ policy }) => policy.home)).toEqual([home, undefined]);
    expect(statSync(home).mode & 0o777).toBe(0o700);
    await withCommandHome(project, [], async () => { expect(running(home)).toHaveLength(1); });
    expect(running(home)).toEqual([]);
  });

  test("a link in its place is not followed, and a workspace that holds it gives a new home each time", async () => {
    const { project, home: person } = at(), home = commandHomePath(project), other = join(person, "other");
    const given = (workspace: string, closed: string[] = []) => withCommandHome(workspace, closed, async extra => extra.home);
    mkdirSync(other, { recursive: true }); mkdirSync(dirname(home), { recursive: true }); symlinkSync(other, home);
    expect(await given(project)).toBeUndefined();
    expect((await commandDownloads(project)).sentence).toContain("is a link");
    await expect(emptyCommandDownloads(project, null)).rejects.toThrow("is a link");
    expect(existsSync(other)).toBe(true);
    rmSync(home);
    expect(await given(project)).toBe(home);
    expect(await given(project, [dirname(home)]), "closed by the signed list").toBeUndefined();
    expect(await given(person), "a workspace around it").toBeUndefined();
  });

  test("emptying takes this one folder, also what cannot be written to, and leaves a signed row", async () => {
    const { project } = at(), home = commandHomePath(project), beside = commandHomePath(join(project, "out")), closed = join(home, "go", "mod");
    expect((await commandDownloads(project)).sentence).toBe("Commands have left no downloads here.");
    for (const folder of [closed, beside]) { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, "a.zip"), Buffer.alloc(2_400_000)); }
    symlinkSync(beside, join(home, "link"));
    chmodSync(closed, 0o500);
    expect((await commandDownloads(project)).sentence).toBe("Downloads of commands take 2 MB.");
    await withCommandHome(project, [], async () => { await expect(emptyCommandDownloads(project, "ana")).rejects.toThrow("A command is still running. Try again when it is done."); });
    writeFileSync(`${home}.999999999.x.running`, "");
    expect((await emptyCommandDownloads(project, "ana")).sentence).toBe("Emptied. That was 2 MB. The next build downloads what it needs again.");
    expect(readdirSync(dirname(home))).toEqual([beside.slice(dirname(beside).length + 1)]);
    expect(statSync(join(beside, "a.zip")).size).toBe(2_400_000);
    expect(rowsNamed(at(), "COMMAND_DOWNLOADS_EMPTIED")).toEqual([expect.objectContaining({ person: "ana", bytes: expect.any(Number) as number })]);
    expect([0, 1, 999_999, 96_400_000, 2_340_000_000].map(sizeInWords)).toEqual(["nothing", "less than 1 MB", "less than 1 MB", "96 MB", "2.3 GB"]);
  });
});

describe("programs that a person installed for themselves", () => {
  const folders = (...names: string[]): string => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-tools-")));
    for (const name of names) mkdirSync(join(root, name), { recursive: true });
    return root;
  };

  test("a name leads to its place when the place is there: from the environment, or where it usually is", () => {
    const root = folders("home/.nvm/versions/node/v22/bin", "home/.pyenv", "home/.cargo/bin", "java", "work/jdk", "home/.ssh/rust", "home/bin"), home = join(root, "home"), work = join(root, "work");
    vi.stubEnv("HOME", home);
    const found = toolHomes(work, [join(home, ".ssh")], { JAVA_HOME: join(root, "java"), RUSTUP_HOME: join(home, ".ssh", "rust"), RBENV_ROOT: "relative", VOLTA_HOME: home, ASDF_DATA_DIR: root, NODE_OPTIONS: "--require x" });
    expect(found.toolNames).toEqual({ NVM_DIR: join(home, ".nvm"), PYENV_ROOT: join(home, ".pyenv"), JAVA_HOME: join(root, "java") });
    expect([...found.readAlso].sort()).toEqual([join(root, "java"), join(home, ".cargo/bin"), join(home, ".nvm"), join(home, ".pyenv")].sort());
    expect(toolHomes(work, [], { JAVA_HOME: join(work, "jdk") }), "a place in the workspace needs no mount").toMatchObject({ toolNames: { JAVA_HOME: join(work, "jdk") }, readAlso: expect.not.arrayContaining([join(work, "jdk")]) as string[] });
    const node = join(home, ".nvm/versions/node/v22/bin");
    expect(pathWithin(found.readAlso, ["/usr/bin", join(home, "bin"), node, node, join(home, ".cargo/bin")].join(":"))).toEqual([node, join(home, ".cargo/bin")]);
    vi.stubEnv("PATH", `${node}:/usr/bin`);
    expect(bwrapLaunchEnv(undefined, { home: "/h", ...found })).toMatchObject({ HOME: "/h", TMPDIR: "/tmp", PATH: `${node}:/usr/local/bin:/usr/bin:/bin`, NVM_DIR: join(home, ".nvm") });
    expect(bwrapLaunchEnv()).toMatchObject({ HOME: "/tmp", PATH: "/usr/local/bin:/usr/bin:/bin" });
    rmSync(root, { recursive: true, force: true });
  });
});

describe.skipIf(!shellFence().available().ok)("inside the real fence", () => {
  test("the second command finds what the first left, another workspace does not, and the home keeps its place", async () => {
    signCommands(at());
    const { project, home: person } = at(), home = commandHomePath(project);
    for (const key of ["RUSTUP_HOME", "PYENV_ROOT", "RBENV_ROOT", "VOLTA_HOME", "ASDF_DATA_DIR", "MISE_DATA_DIR", "JAVA_HOME"]) vi.stubEnv(key, undefined);
    vi.stubEnv("NVM_DIR", join(person, ".nvm"));
    mkdirSync(join(person, ".nvm"), { recursive: true });
    await own('mkdir -p "$HOME" && echo kept > "$HOME/found" && printf "[core]\\n\\thooksPath = out\\n" > "$HOME/.gitconfig"');
    expect((await own('cat "$HOME/found"; echo "$NVM_DIR"')).text).toBe(`kept\n${realpathSync(join(person, ".nvm"))}`);
    expect((await own('echo x > "$NVM_DIR/x"')).exitCode).not.toBe(0);
    expect((await own('cd / && mv "$HOME" "$TMPDIR/gone"; ln -s / "$HOME.x"; ls "$HOME/found"')).exitCode).toBe(0);
    expect(readFileSync(join(home, "found"), "utf8")).toBe("kept\n");
    // AMC's own Git call has another home: with this one it would close the folder "out".
    execFileSync("git", ["init", "-q", project]);
    expect((await own("echo y > out/y")).exitCode).toBe(0);
    const [row] = rowsNamed(at(), "PERSON_COMMAND");
    expect(row).toMatchObject({ limits: { toolNames: ["NVM_DIR"] } });
    expect(JSON.stringify(row)).not.toContain(".nvm");
  }, 60_000);
});
