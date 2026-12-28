import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { asStored, keyFrom, keyProgram, KeyProgramError, programIn, programName, warmKey, type KeyProgram } from "../src/credentials/keyProgram.js";
import { recordedAiFailure } from "../src/llm/aiFailures.js";

let home: string, folder: string, bin: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-password-")));
  bin = join(home, "bin"); folder = join(home, "project");
  mkdirSync(folder); mkdirSync(bin);
  vi.stubEnv("HOME", home);
  vi.stubEnv("PATH", bin);
});
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

function executable(path: string, body = "echo fixture"): string {
  writeFileSync(path, "#!/bin/sh\n" + body + "\n", { mode: 0o700 });
  return path;
}
const own = (...argv: string[]): KeyProgram => ({ from: "own", argv });

it.each([
  ["bitwarden", "bw", "one", ["get", "password", "one", "--nointeraction"]],
  ["1password", "op", "op://Vault/one", ["read", "op://Vault/one"]],
  ["pass", "pass", "ai/one", ["show", "ai/one"]]
] as const)("prepares the exact arguments for %s", (kind, name, item, words) => {
  const path = executable(join(bin, name));
  const program = keyProgram(kind, [item], folder);
  expect(program).toEqual({ from: kind, argv: [path, ...words] });
  expect(programIn(asStored(program))).toEqual(program);
  expect(() => keyProgram(kind, ["-bad"], folder)).toThrow(/one name/);
});

it("names the Mac keychain item without asking for it", () => {
  if (process.platform === "darwin") {
    expect(keyProgram("keychain", ["My item"], folder).argv).toEqual(["/usr/bin/security", "find-generic-password", "-w", "-s", "My item"]);
  } else expect(() => keyProgram("keychain", ["My item"], folder)).toThrow(/Mac only/);
});

it("checks the stored shape, normalized command and words", () => {
  expect(programIn("a pasted key")).toBeNull();
  expect(() => programIn("amc-asks-a-program:{}")).toThrow(KeyProgramError);
  const command = executable(join(bin, "helper"));
  expect(() => keyProgram("own", [], folder)).toThrow(/program first/);
  for (const path of ["bin/helper", bin + "/../bin/helper"]) expect(() => keyProgram("own", [path], folder)).toThrow(/whole path/);
  expect(() => keyProgram("own", [command, "x\ny"], folder)).toThrow(/32/);
  expect(programName(keyProgram("own", [" helper ", "", " item "], folder))).toBe("helper");
});

it.each(["inside", "into", "out", "through", "alias", "missing folder", "gone", "loop"])("checks %s at selection and before both kinds of start", async kind => {
  const inner = executable(join(folder, "inside")), outside = executable(join(bin, "good"));
  const out = join(folder, "link"), alias = join(home, "alias"), link = join(bin, "link");
  symlinkSync(outside, out); symlinkSync(folder, alias);
  const cycle = join(bin, "cycle");
  if (kind === "loop") symlinkSync(bin, cycle);
  symlinkSync(kind === "through" ? out : kind === "loop" ? join(cycle, "link") : inner, link);
  const root = kind === "alias" ? alias : kind === "missing folder" ? join(home, "gone") : folder;
  const path = kind === "out" ? out : kind === "inside" || kind === "alias" ? inner : kind === "gone" ? join(bin, "gone") : kind === "missing folder" ? outside : link;
  const gone = kind === "gone" || kind === "loop";
  const why = gone ? /cannot start/ : kind === "missing folder" ? /cannot look at the folder/ : /in the folder where your AIs work/;
  try {
    expect(() => keyProgram("own", [path], root)).toThrow(gone ? /did not find/ : why);
    expect(() => keyFrom(own(path), root)).toThrow(why);
    await expect(warmKey(own(path), root)).rejects.toThrow(why);
  } finally { if (kind === "loop") unlinkSync(cycle); }
});

it("resolves each link afresh, preserving the name for a binary and using the real file for a script", async () => {
  const link = join(bin, "chosen"), script = executable(join(bin, "script"), 'echo "$0"');
  symlinkSync("/bin/sh", link);
  expect(keyFrom(own(link, "-c", 'echo "$0"'), folder)).toBe(link);
  unlinkSync(link); symlinkSync(script, link);
  const program = keyProgram("own", [link], folder);
  expect(await warmKey(program, folder)).toBe(script);
  unlinkSync(link); symlinkSync(executable(join(bin, "next"), "echo next"), link);
  expect(await warmKey(program, folder)).toBe("next");
});

it("names command paths only for the person choosing or testing the key", async () => {
  const path = executable(join(bin, "reader")), file = executable(join(folder, "private"));
  for (const word of [file, "--from=" + file, "~/project/private", "project/private", folder, "project/"]) {
    const program = own(path, word);
    expect(() => keyProgram("own", program.argv, folder)).toThrow('word "' + word + '"');
    await expect(warmKey(program, folder)).rejects.toThrow(/name one that stands outside/);
    expect(() => keyFrom(program, folder)).toThrow(/^AMC read a word of this command as a place in the folder where your AIs work, so an AI could change it\. To see which word it is, test the key under Connections or choose the program again\.$/);
  }
  expect(keyFrom(keyProgram("own", [path, "project", "project/absent", path], folder), folder)).toBe("fixture");
});

it("without a named folder, leaves programs and files under .amc workspaces alone", () => {
  mkdirSync(join(folder, ".amc"));
  const path = executable(join(folder, "reader"));
  expect(() => keyFrom(own(path), null)).toThrow(/holds .amc/);
  expect(() => keyFrom(own("/bin/echo", path), null)).toThrow(/holds .amc/);
  expect(keyFrom(own("/bin/echo", "outside"), null)).toBe("outside");
});

it.each(["echo secret; exit 9", "printf '\\nsecret\\n'", "printf 'a\\tb\\n'"])("discards unusable output from %s", async body => {
  const program = own(executable(join(bin, "reader"), body));
  const why = body.includes("exit") ? /gave no key and ended with code 9/ : /first line is not a key/;
  expect(() => keyFrom(program, folder)).toThrow(why);
  await expect(warmKey(program, folder)).rejects.toThrow(why);
});

it("retries a location refusal immediately, remembers a failed start for 15 seconds and keeps the first line", () => {
  const path = executable(join(bin, "reader"), "echo start >> count; exit 3"), program = own(path);
  const now = Date.now(), time = vi.spyOn(Date, "now").mockReturnValue(now);
  expect(() => keyFrom(program, bin)).toThrow(/could change it/);
  expect(() => keyFrom(program, folder)).toThrow(/code 3/);
  executable(path, "echo start >> count; echo first; echo second");
  time.mockReturnValue(now + 14999);
  expect(() => keyFrom(program, folder)).toThrow(/code 3/);
  time.mockReturnValue(now + 15000);
  expect(keyFrom(program, folder)).toBe("first");
  expect(keyFrom(program, folder)).toBe("first");
  expect(readFileSync(join(home, "count"), "utf8")).toBe("start\nstart\n");
});

it("allows other work and ends an unanswered key test after 30 seconds", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const answer = warmKey(own(executable(join(bin, "slow"), "exec /bin/sleep 40")), folder);
  const ended = vi.fn();
  const result = answer.catch(error => { ended(); return error; });
  await vi.advanceTimersByTimeAsync(29999);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toMatchObject({ name: "KeyProgramError", message: expect.stringContaining("30 seconds") });
});

it.each(["known", "unknown"])("passes only real outside folders in PATH with a %s workspace", async kind => {
  mkdirSync(join(folder, ".amc"));
  const alias = join(home, "link"), colon = join(home, "a:b"), through = join(home, "through");
  mkdirSync(colon); symlinkSync(colon, through); symlinkSync(folder, alias);
  vi.stubEnv("PATH", [folder, alias, "relative", "", through, bin].join(":"));
  const program = own(executable(join(bin, "reader"), 'echo "$PATH"'));
  expect(keyFrom(program, kind === "known" ? folder : null)).toBe(bin);
  expect(await warmKey(program, folder)).toBe(bin);
  for (const path of [folder, undefined]) {
    vi.stubEnv("PATH", path);
    expect(await warmKey(program, folder)).toBe("/usr/bin:/bin");
  }
});

it("uses the outside interpreter or helper and gives no key when it is gone", async () => {
  vi.stubEnv("PATH", folder + ":" + bin);
  for (const name of ["helper", "node"]) {
    const bad = join(home, "bad");
    executable(join(folder, name), 'echo bad > "' + bad + '"');
    const good = executable(join(bin, name));
    const script = executable(join(bin, "ask-" + name), name);
    if (name === "node") writeFileSync(script, "#!/usr/bin/env node\n");
    const program = own(script);
    expect(await warmKey(program, folder)).toBe("fixture");
    chmodSync(good, 0o600);
    await expect(warmKey(program, folder)).rejects.toThrow(/gave no key/);
    expect(existsSync(bad)).toBe(false);
  }
});

it("distinguishes a recorded password program refusal from an absent key", () => {
  const prefix = "Your password program gave AMC no key for this AI, so nothing was sent.";
  for (const text of [prefix + " Unlock it, then send your words again.", prefix + " Unlock it, then send your words again, or press Test the key under Connections to see why."]) {
    expect(recordedAiFailure(false, "MISSING_CREDENTIAL", text)).toBe("KEY_PROGRAM");
  }
  expect(recordedAiFailure(false, "MISSING_CREDENTIAL", "No key is saved.")).toBeNull();
});
