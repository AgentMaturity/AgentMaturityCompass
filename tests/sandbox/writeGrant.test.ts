/**
 * What AMC looks for in a folder before a command may change it, on any system, and on a Mac what a real command can then
 * do in a copy made with git clone, beside a socket file and a pipe of another program, and with a socket file of its own.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seatbeltNativeShell } from "../../src/sandbox/seatbeltNativeShell.js";
import type { SandboxOutcome, SandboxPolicy } from "../../src/sandbox/sandboxTypes.js";
import { closedForRecord, closedNote, forgetWriteGrants, refuseWhatLeadsOutside, writeGrant, writeGrantAtOnce, writeGrantLimits, type WriteGrantQuestion } from "../../src/sandbox/writeGrant.js";

let root: string, ws: string, outside: string;
const servers: Server[] = [], programs: ChildProcess[] = [];
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-wg-")));
  ws = join(root, "ws"); outside = join(root, "outside");
  mkdirSync(join(ws, "src"), { recursive: true }); mkdirSync(outside);
  writeFileSync(join(ws, "src", "a.ts"), "a");
  forgetWriteGrants();
  vi.stubEnv("HOME", join(root, "home")); // the look for secret files stays out of the home folder of the person who runs this
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const program of programs.splice(0)) program.kill("SIGKILL");
  await Promise.all(servers.splice(0).map(server => new Promise(done => server.close(done))));
  rmSync(root, { recursive: true, force: true });
});
const ask = (extra: Partial<WriteGrantQuestion> = {}): WriteGrantQuestion => ({ places: [{ at: ws, as: ws }], writable: [ws], denied: [join(ws, ".amc")], ...extra });
const nothing = { files: [], folders: [], hidden: [], sockets: [], pipes: [] };
function shareWithOutside(inside: string, name = inside.replaceAll("/", "_")): string {
  const path = join(ws, inside);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(join(outside, name), "shared");
  linkSync(join(outside, name), path);
  return path;
}
async function listen(path: string): Promise<string[]> {
  const heard: string[] = [], server = createServer(socket => { heard.push("reached"); socket.end("outside"); });
  servers.push(server);
  await new Promise<void>(done => server.listen(path, done));
  return heard;
}

describe("the look through a folder", () => {
  test("a project of 25,000 files passes", async () => {
    for (let folder = 0; folder < 50; folder++) {
      mkdirSync(join(ws, "many", String(folder)), { recursive: true });
      for (let file = 0; file < 500; file++) writeFileSync(join(ws, "many", String(folder), String(file)), "");
    }
    expect(await writeGrant(ask())).toEqual(nothing);
  });

  test("a file with two names inside is harmless; one name outside closes every name inside", async () => {
    linkSync(join(ws, "src", "a.ts"), join(ws, "b.ts"));
    expect(await writeGrant(ask())).toEqual(nothing);
    const one = shareWithOutside("src/shared.txt"), two = join(ws, "again.txt");
    linkSync(one, two);
    expect([...(await writeGrant(ask())).files].sort()).toEqual([two, one].sort());
  });

  test("a name in a part that commands cannot change, or in AMC's own folder, counts as outside", async () => {
    mkdirSync(join(ws, ".amc")); writeFileSync(join(ws, ".amc", "tools.yaml"), "rules"); linkSync(join(ws, ".amc", "tools.yaml"), join(ws, "src", "rules.yaml"));
    expect(await writeGrant(ask())).toEqual({ ...nothing, hidden: [join(ws, "src", "rules.yaml")] });
    linkSync(join(ws, "src", "a.ts"), join(ws, "b.ts"));
    expect((await writeGrant(ask({ places: [{ at: join(ws, "src"), as: join(ws, "src") }], writable: [join(ws, "src")] }))).files).toEqual([join(ws, "src", "a.ts")]);
  });

  test("a second name of a secret file is closed for reading, wherever the secret lies", async () => {
    const alias = shareWithOutside("notes.txt", "id_secret");
    expect(await writeGrant(ask({ denied: [join(ws, ".amc"), outside] }))).toEqual({ ...nothing, hidden: [alias] });
    expect(await writeGrant(ask({ denied: [join(ws, ".amc"), join(outside, "id_secret")] }))).toEqual({ ...nothing, hidden: [alias] });
  });

  test("when AMC cannot look through the secret places in time, a shared file is not readable, and packages and Git still are", async () => {
    const alias = shareWithOutside("notes.txt", "id_secret"), object = shareWithOutside(".git/objects/ab/cd");
    shareWithOutside("node_modules/left/index.js");
    const slow = { ...writeGrantLimits, secretMilliseconds: -1 };
    expect(await writeGrant(ask({ denied: [outside] }), slow)).toEqual({ ...nothing, files: [object], hidden: [alias], folders: [join(ws, "node_modules")] });
  });

  test("a shared file of a package closes the folder of packages, and nothing beside it", async () => {
    shareWithOutside("node_modules/left/index.js"); shareWithOutside("node_modules/left/node_modules/deep/index.js"); shareWithOutside("web/.venv/lib/x.py");
    const found = await writeGrant(ask());
    expect({ ...found, folders: [...found.folders].sort() }).toEqual({ ...nothing, folders: [join(ws, "node_modules"), join(ws, "web", ".venv")] });
  });

  test("more than 200 shared files stop with what helps", async () => {
    for (let file = 0; file < 201; file++) shareWithOutside(`data/${file}`);
    await expect(writeGrant(ask())).rejects.toThrow("More than 200 files here share their content with files outside this folder, and a command could change both. Make an ordinary copy of this folder and work there. Then commands work.");
    mkdirSync(join(ws, ".git", "objects", "ab"), { recursive: true });
    linkSync(join(ws, "data", "1"), join(ws, ".git", "objects", "ab", "cd"));
    await expect(writeGrant(ask())).rejects.toThrow("In a copy made with git clone, run git gc once in your own terminal. Then commands work.");
  });

  test("socket files and pipes are found, a link that leads outside is not followed", async () => {
    await listen(join(ws, "src", "s.sock"));
    execFileSync("mkfifo", [join(ws, "p")]);
    await listen(join(outside, "o.sock")); symlinkSync(outside, join(ws, "link"));
    expect(await writeGrant(ask())).toEqual({ ...nothing, sockets: [join(ws, "src", "s.sock")], pipes: [join(ws, "p")] });
  });

  test("too many files and too much time stop with a sentence, and a stopped command does not wait", async () => {
    await expect(writeGrant(ask(), { ...writeGrantLimits, entries: 1 })).rejects.toThrow("This folder has more than 1 files. Open a smaller folder.");
    await expect(writeGrant(ask(), { ...writeGrantLimits, milliseconds: -1000 })).rejects.toThrow("AMC could not look through this folder in");
    expect(writeGrantLimits).toMatchObject({ entries: 500_000, milliseconds: 10_000 });
    for (let file = 0; file < 6_000; file++) writeFileSync(join(ws, String(file)), "");
    await expect(writeGrant(ask({ signal: AbortSignal.abort() }))).rejects.toThrow("The command was stopped before it started.");
  });

  test("the answer counts for a minute and for one signed list only", async () => {
    const signed = ask({ policySha256: "a".repeat(64) });
    await writeGrant(signed);
    const shared = shareWithOutside("later.txt");
    expect((await writeGrant(signed)).files).toEqual([]);
    expect((await writeGrant(ask({ policySha256: "b".repeat(64) }))).files).toEqual([shared]);
    expect((await writeGrant(ask())).files).toEqual([shared]);
    expect((await writeGrant(signed, { ...writeGrantLimits, keptMilliseconds: -1 })).files).toEqual([shared]);
  });

  test("a run that cannot close single files refuses them", () => {
    expect(() => refuseWhatLeadsOutside(writeGrantAtOnce(ask()))).not.toThrow();
    execFileSync("mkfifo", [join(ws, "p")]);
    expect(() => refuseWhatLeadsOutside(writeGrantAtOnce(ask()))).toThrow("A program left a socket file or a pipe in this folder");
    shareWithOutside("x");
    expect(() => refuseWhatLeadsOutside(writeGrantAtOnce(ask()))).toThrow("Files here share their content with files outside this folder");
  });

  test("the record names closed folders and counts files; the line under a command names what it could not change", () => {
    const grant = { ...nothing, files: [join(ws, "secret-plan.txt")], folders: [join(ws, "node_modules")] };
    expect(closedForRecord(grant, ws)).toEqual({ closed: { files: 1, folders: ["node_modules"], folderCount: 1 } });
    expect(closedForRecord(nothing, ws)).toEqual({});
    expect(closedNote(grant, ws, true, "EPERM: operation not permitted, open 'node_modules/x'")).toContain("\namc: node_modules shares files with a folder outside this one, so commands cannot change it here.");
    expect(closedNote(grant, ws, true, "tee: secret-plan.txt: Operation not permitted\n")).toContain("amc: one of these files shares its content with a file outside this one");
    expect(closedNote(grant, ws, true, "other.txt: Operation not permitted\n")).toBe("other.txt: Operation not permitted\n");
    expect(closedNote(grant, ws, false, "node_modules: EPERM")).toBe("node_modules: EPERM");
    expect(closedNote({ ...nothing, hidden: [join(ws, "k")] }, ws, true, "cat: k: Operation not permitted\n")).toContain("so commands cannot read or change it here.");
  });
});

const backend = seatbeltNativeShell();
const macTest = process.platform === "darwin" && (backend.available().ok || process.env.AMC_REQUIRE_REAL_SANDBOX === "1") ? test : test.skip;
async function run(script: string, extra: Partial<SandboxPolicy> = {}): Promise<SandboxOutcome> {
  const outcome = await backend.run(["/bin/sh", "-c", script], ws, { writableRoots: [ws], timeoutMs: 20_000, ...extra });
  expect(outcome.confined, JSON.stringify(outcome)).toBe(true);
  return outcome;
}

describe("a real command inside the fence of a Mac", () => {
  macTest("in a copy made with git clone the shared files stay as they are and everything else works", async () => {
    const git = (cwd: string, ...words: string[]): string => execFileSync("/usr/bin/git", ["-c", "user.name=T", "-c", "user.email=t@example.org", ...words], { cwd, encoding: "utf8" });
    const from = join(root, "from"); mkdirSync(from);
    git(from, "init", "-q"); writeFileSync(join(from, "f"), "one"); git(from, "add", "f"); git(from, "commit", "-qm", "one");
    rmSync(ws, { recursive: true }); git(root, "clone", "-q", from, ws);
    const shared = (await writeGrant(ask())).files;
    expect(shared.length).toBeGreaterThan(0);
    const before = shared.map(path => readFileSync(path));
    const outcome = await run(`for f in ${shared.map(path => `'${path}'`).join(" ")}; do chmod u+w "$f"; echo x >> "$f"; mv "$f" "$f.x"; mv "$(dirname "$f")" "$(dirname "$f").x"; done 2>/dev/null; echo two > g && git add g && git -c user.name=T -c user.email=t@example.org commit -qm two && git log --oneline | wc -l`);
    expect(outcome.stdout.trim()).toBe("2");
    expect(shared.map(path => readFileSync(path))).toEqual(before);
    expect(outcome.enforcement?.closed).toEqual({ files: shared.length, folders: [], folderCount: 0 });
  });

  macTest("a shared package closes its folder, with a line that says why", async () => {
    const path = shareWithOutside("node_modules/left/index.js");
    const outcome = await run("mv node_modules other; echo x > node_modules/new; echo ok > fine.txt; echo x > node_modules/left/index.js");
    expect(readFileSync(path, "utf8")).toBe("shared");
    expect(existsSync(join(ws, "node_modules", "new"))).toBe(false);
    expect(readFileSync(join(ws, "fine.txt"), "utf8")).toBe("ok\n");
    expect(outcome.stderr).toContain("amc: node_modules shares files with a folder outside this one");
    expect(outcome.enforcement?.closed).toEqual({ files: 0, folders: ["node_modules"], folderCount: 1 });
  });

  macTest("a program uses a socket file of its own; the one of another program stays closed by every way", async () => {
    mkdirSync(join(ws, "deep", "in"), { recursive: true });
    const heard = await listen(join(ws, "deep", "in", "s.sock"));
    writeFileSync(join(ws, "try.cjs"), `const net=require("node:net"),t=process.env.TMPDIR;
const reach=p=>new Promise(d=>{const s=net.connect(p);s.on("data",x=>{d("reached "+x)});s.on("error",e=>d(e.code))});
(async()=>{const own=net.createServer(c=>c.end("own")).listen(t+"/tsx-501.pipe");await new Promise(d=>own.on("listening",d));
console.log(await reach(t+"/tsx-501.pipe"));own.close();
for(const p of ["deep/in/s.sock",t+"/soft",t+"/hard",t+"/folder/s.sock",t+"/in/s.sock",t+"/deep/in/s.sock"])console.log(await reach(p));
net.createServer().listen("here.sock").on("error",e=>console.log("here",e.code));})()`);
    const outcome = await run(`ln -s "$PWD/deep/in/s.sock" "$TMPDIR/soft"; ln deep/in/s.sock "$TMPDIR/hard"; ln -s "$PWD/deep/in" "$TMPDIR/folder"; mv deep/in "$TMPDIR/in"; mv deep "$TMPDIR/deep"; mv deep/in/s.sock "$TMPDIR/hard"; '${process.execPath}' try.cjs`);
    const said = outcome.stdout.trim().split("\n");
    expect(said[0]).toBe("reached own");
    expect(said).toHaveLength(8);
    for (const answer of said.slice(1, -1)) expect(answer).toMatch(/^(EPERM|ENOENT)$/);
    expect(said.at(-1)).toBe("here EPERM");
    expect(heard).toEqual([]);
  });

  macTest("what a command writes into the pipe of another program does not arrive, and it reads nothing from it", async () => {
    execFileSync("mkfifo", [join(ws, "p")]);
    const heard = join(outside, "heard"); writeFileSync(heard, "");
    programs.push(spawn("/bin/sh", ["-c", `exec cat '${join(ws, "p")}' >> '${heard}'`], { stdio: "ignore" }));
    const outcome = await run('(echo secret > p) 2>/dev/null || echo closed; mv p "$TMPDIR/p" 2>/dev/null || echo stays; (cat p) 2>/dev/null || echo unread; mkfifo "$TMPDIR/own" && echo own');
    expect(outcome.stdout.trim().split("\n")).toEqual(["closed", "stays", "unread", "own"]);
    expect(readFileSync(heard, "utf8")).toBe("");
  });

  macTest("a second name of a secret file can be neither read nor changed", async () => {
    copyFileSync(join(ws, "src", "a.ts"), join(outside, "key")); appendFileSync(join(outside, "key"), "-owned-canary"); linkSync(join(outside, "key"), join(ws, "notes.txt"));
    const outcome = await run("cat notes.txt; mv notes.txt n2; cat n2; true", { readDeny: [outside] });
    expect(outcome.stdout).toBe("");
  });

  macTest("a stop names its reason instead of a failed launch", async () => {
    for (let file = 0; file < 201; file++) shareWithOutside(`data/${file}`);
    const outcome = await backend.run(["/bin/sh", "-c", "echo ran > ran"], ws, { writableRoots: [ws], timeoutMs: 5_000 });
    expect(outcome).toMatchObject({ confined: false, exitCode: null, failure: { reason: expect.stringContaining("More than 200 files here share their content") as string } });
    expect(existsSync(join(ws, "ran"))).toBe(false);
  });
});
