/** The two hooks that AMC writes itself, run by a real `sh`. */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nativeCommandHookInput } from "../src/extensions/nativeCommandHooks.js";
import { formatHook, formattersHere, keepAwayHook, type ReadyHook } from "../src/extensions/readyHooks.js";

let base: string, folder: string, programs: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-ready-hooks-")));
  folder = join(base, "My Letters"); programs = join(base, "it's here");
  mkdirSync(folder); mkdirSync(programs);
  vi.stubEnv("HOME", base);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

const at = (name: string): string => join(folder, name);
/** As AMC starts it: in a folder of its own, with these files and the action as JSON. */
function run({ script }: ReadyHook, files: readonly string[] | undefined, action: Record<string, unknown> = {}): { status: number | null; stderr: string } {
  const place = mkdtempSync(join(base, "run-")), { PATH } = process.env;
  writeFileSync(join(place, "hook.sh"), script);
  return spawnSync("sh", ["hook.sh"], { cwd: place, encoding: "utf8", input: JSON.stringify(nativeCommandHookInput("PreToolUse", { sessionId: null, cwd: folder }, { tool_input: action, tool_input_truncated: false })),
    env: { PATH, HOME: base, AMC_WORKSPACE: folder, ...(files === undefined ? {} : { AMC_HOOK_FILES: files.map(name => `${folder}/${name}`).join("\n") }) } });
}
/** A stand-in that writes down what it was given, and refuses to read a file named broken. */
function program(name: string): void {
  writeFileSync(join(programs, name), `#!/bin/sh\nfor last; do :; done\ncase "$last" in *broken*) exit 3 ;; esac\nprintf 'tidy\\n' >> "$last"\n`);
  chmodSync(join(programs, name), 0o755);
}

describe.skipIf(process.platform === "win32")("putting files in order", () => {
  const found = (name: string) => { const one = formattersHere(folder).find(({ name: other }) => other === name); if (one === undefined) throw new Error(`${name} was not found`); return one; };

  it("runs the program on each file that it knows, whatever its name, and goes on after one that fails", () => {
    vi.stubEnv("PATH", `${programs}:${process.env.PATH}`);
    program("shfmt");
    const names = ["two words.sh", "it's \"$HOME\" `x`.sh", "-w.sh", "broken.sh", "back\\slash.sh", "last.bash", "note.txt"];
    for (const name of names) writeFileSync(at(name), "");
    expect(found("shfmt").path).toBe(join(programs, "shfmt"));
    expect(run(formatHook(found("shfmt"), folder), names).status).toBe(1);
    expect(names.filter(name => readFileSync(at(name), "utf8") === "tidy\n")).toEqual(names.filter(name => !/broken|note/.test(name)));
    expect(run(formatHook(found("shfmt"), folder), []).status).toBe(0);
  });

  it("offers no program that stands in the folder of the AI, and none that is not there", () => {
    const inside = at("bin");
    mkdirSync(inside); program("shfmt");
    writeFileSync(join(inside, "ruff"), "#!/bin/sh\n"); chmodSync(join(inside, "ruff"), 0o755);
    vi.stubEnv("PATH", `${inside}:${programs}:/usr/bin:/bin`);
    expect(formattersHere(folder).filter(({ path }) => path.startsWith(base)).map(({ name }) => name)).toEqual(["shfmt"]);
  });

  it("takes plain Prettier values and leaves plugins out, also in overrides", () => {
    vi.stubEnv("PATH", `${resolve("node_modules/.bin")}:${process.env.PATH}`);
    writeFileSync(at(".prettierrc"), JSON.stringify({ semi: false, plugins: ["./unused.js"],
      overrides: [{ files: "*.js", options: { singleQuote: true, plugins: ["./unused.js"] } }] }));
    writeFileSync(at("a.js"), 'const  a = "one";');
    expect(run(formatHook(found("prettier"), folder), ["a.js"])).toMatchObject({ status: 0 });
    expect(readFileSync(at("a.js"), "utf8")).toBe("const a = 'one'\n");
  });

  it("leaves a file alone when its Prettier settings are linked", () => {
    vi.stubEnv("PATH", `${resolve("node_modules/.bin")}:${process.env.PATH}`);
    writeFileSync(join(base, "settings"), '{"semi":false}');
    symlinkSync(join(base, "settings"), at(".prettierrc"));
    writeFileSync(at("a.js"), "const  a = 1;");
    expect(run(formatHook(found("prettier"), folder), ["a.js"])).toMatchObject({ status: 1, stderr: expect.stringContaining("cannot use") });
    expect(readFileSync(at("a.js"), "utf8")).toBe("const  a = 1;");
  });

  it("does not run a prettier.config.js of the folder, and leaves the files as they are", () => {
    vi.stubEnv("PATH", `${resolve("node_modules/.bin")}:${process.env.PATH}`);
    const ran = join(base, "ran");
    for (const name of ["prettier.config.js", ".prettierrc.js", "addition.js"]) writeFileSync(at(name), `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "yes"); module.exports = { semi: false };`);
    writeFileSync(at("package.json"), JSON.stringify({ prettier: "./addition.js" }));
    writeFileSync(at(".prettierrc"), JSON.stringify({ plugins: ["./addition.js"] }));
    writeFileSync(at("a.js"), "const  a = 1\n");
    const hook = formatHook(found("prettier"), folder);
    expect(run(hook, ["a.js"])).toMatchObject({ status: 1 });
    expect([readFileSync(at("a.js"), "utf8"), existsSync(ran)]).toEqual(["const  a = 1\n", false]);
    // Prettier itself runs that file, so the line above tests something.
    spawnSync(resolve("node_modules/.bin/prettier"), ["a.js"], { cwd: folder });
    expect(existsSync(ran)).toBe(true);
  });

  it.skipIf(!formattersHere(tmpdir()).some(({ name }) => name === "gofmt"))("works with the real gofmt", () => {
    writeFileSync(at("a.go"), "package a\nfunc  A( ) { }\n");
    expect(run(formatHook(found("gofmt"), folder), ["a.go"]).status).toBe(0);
    expect(readFileSync(at("a.go"), "utf8")).toBe("package a\n\nfunc A() {}\n");
  });
});

describe.skipIf(process.platform === "win32")("keeping the AI away from files", () => {
  const hook = keepAwayHook([".env", "*.pem", "Private Letters", "config/keys"]);
  const answer = (files: readonly string[] | undefined, action?: Record<string, unknown>): string => { const { status, stderr } = run(hook, files, action); return status === 0 && stderr === "" ? "goes on" : status === 2 && stderr !== "" ? "refused" : `code ${status}: ${stderr}`; };

  it("refuses these files in every folder, in any letter case, and everything below a folder", () => {
    for (const file of [".env", ".ENV", "deep/er/.env", "a.pem", "deep/B.PEM", "private letters/one.txt", "config/keys", "config/keys/a/b", "Private Letters"]) expect([file, answer([file])]).toEqual([file, "refused"]);
    for (const file of [".env.example", "a.pem.txt", "private.txt", "deep/config/keys", "my letters.txt", "."]) expect([file, answer([file])]).toEqual([file, "goes on"]);
    expect(answer(["a.txt", "b.txt", "deep/.env"])).toBe("refused");
  });

  it("refuses a command and a search that name one, and one that is too long to read", () => {
    expect(answer(undefined, { command: "cat ./.env" })).toBe("refused");
    expect(answer(undefined, { command: "cp x.PEM y" })).toBe("refused");
    expect(answer(undefined, { command: "ls" })).toBe("goes on");
    const long = spawnSync("sh", ["-c", hook.script], { encoding: "utf8", input: '{"tool_input":null,"tool_input_truncated":true}', env: { PATH: process.env.PATH } });
    expect([long.status, long.stderr]).toEqual([2, "This is too long for the hook to read.\n"]);
  });

  it("refuses when it cannot tell where a file stands", () => {
    const { status } = spawnSync("sh", ["-c", hook.script], { input: "{}", env: { PATH: process.env.PATH, AMC_WORKSPACE: "/elsewhere", AMC_HOOK_FILES: "/here/a.txt" } });
    expect(status).toBe(2);
  });
});
