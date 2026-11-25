import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A stand-in for the docker or podman program (HP-17 tests). It never runs a container: it records each call's argv,
 * environment and working directory to `calls.jsonl` beside it, and plays the answers in `fake.json` for `--version`,
 * `image inspect`, `run`, `kill`, `rm` and `ps`. A `run` with `hang` waits until it is terminated, and records that; an answer with
 * `vanish` deletes the program, as if it were removed between AMC's checks and the run.
 * Written in Node so that no shell adds variables (PWD, SHLVL) to the environment it records.
 */
export interface FakeAnswer { readonly code?: number; readonly stdout?: string; readonly stderr?: string; readonly hang?: boolean; readonly vanish?: boolean }
export type FakeScript = Partial<Record<"version" | "inspect" | "run" | "kill" | "rm" | "ps", FakeAnswer>>;
export interface FakeCall { readonly argv: readonly string[]; readonly env: Record<string, string>; readonly cwd: string; readonly script?: string }

const SOURCE = String.raw`
const fs = require("node:fs"), path = require("node:path");
const dir = __dirname, args = process.argv.slice(2);
const log = entry => fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify(entry) + "\n");
const config = JSON.parse(fs.readFileSync(path.join(dir, "fake.json"), "utf8"));
const kind = args[0] === "--version" ? "version" : args[0] === "image" ? "inspect" : args[0];
const mount = args.find(arg => arg.startsWith("--mount=") && arg.endsWith(",destination=/amc-run/script.sh,readonly"));
const source = mount === undefined ? undefined : /source=([^,]*),/.exec(mount)[1];
log({ argv: args, env: process.env, cwd: process.cwd(), ...(source === undefined ? {} : { script: fs.readFileSync(source, "utf8") }) });
const answer = config[kind] || {};
if (answer.vanish) fs.rmSync(__filename);
if (answer.hang) {
  process.on("SIGTERM", () => { log({ argv: ["<terminated>"], env: {}, cwd: "" }); process.exit(143); });
  setInterval(() => {}, 1000);
} else {
  if (answer.stdout) process.stdout.write(answer.stdout);
  if (answer.stderr) process.stderr.write(answer.stderr);
  process.exitCode = answer.code ?? 0;
}
`;

export function installFakeContainerCli(dir: string, name: "docker" | "podman", script: FakeScript = {}): { cli: string; calls: () => FakeCall[]; answer: (next: FakeScript) => void } {
  mkdirSync(dir, { recursive: true });
  const cli = join(dir, name);
  writeFileSync(cli, `#!${process.execPath}\n${SOURCE}`);
  chmodSync(cli, 0o755);
  const answer = (next: FakeScript): void => writeFileSync(join(dir, "fake.json"), JSON.stringify({ version: { stdout: `${name} version 0.0-fake\n` }, inspect: { stdout: "sha256:fake\n" }, ...next }));
  answer(script);
  const calls = (): FakeCall[] => {
    const file = join(dir, "calls.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as FakeCall)
      // macOS adds __CF_USER_TEXT_ENCODING to every process it starts; it does not come from AMC.
      .map(({ env: { __CF_USER_TEXT_ENCODING: _added, ...env }, ...call }) => ({ ...call, env })) : [];
  };
  return { cli, calls, answer };
}
