import { posix } from "node:path";
import { ordinaryAwkArgs, ordinaryMakeArgs } from "./shellBuildFilterArgs.js";
import { ordinarySedArgs } from "./shellSedPolicy.js";

/** A language, launcher, or tool whose arguments can select a program. Only listed shapes use prefix grants. */
interface ProgramPolicy {
  readonly info: readonly string[];
  readonly script?: "file" | "node" | "javascript" | "swift" | "php";
  readonly endOptions?: true;
  readonly acceptsArgs?: (argv: readonly string[]) => boolean;
  readonly stdinIsData?: true;
  readonly ordinaryVerbs?: readonly string[];
}

const helpVersion = ["--help", "--version"];
const python: ProgramPolicy = { info: [...helpVersion, "-h", "-V"], script: "file", endOptions: true };
const node: ProgramPolicy = { info: [...helpVersion, "-h", "-v"], script: "node", endOptions: true };
const awk: ProgramPolicy = { info: helpVersion, acceptsArgs: ordinaryAwkArgs, stdinIsData: true };
const sed: ProgramPolicy = { info: helpVersion, acceptsArgs: ordinarySedArgs, stdinIsData: true };
const make: ProgramPolicy = { info: helpVersion, acceptsArgs: ordinaryMakeArgs };
// Only these applets delegate the outer approval decision to the ordinary child reader.
const busyboxApplets = new Set(["awk", "sed", "sh", "env", "find", "xargs", "timeout", "nice", "nohup", "time",
  "basename", "cat", "chmod", "cut", "dd", "dirname", "echo", "false", "grep", "head", "ls", "mv", "pwd",
  "rm", "tail", "tr", "true", "uniq", "wc"]);
const packageScripts = ["run", "run-script", "test", "start", "stop", "restart", "install", "ci", "list", "ls", "publish", "pack"];
const policies: Readonly<Record<string, ProgramPolicy>> = {
  python, pypy: python, node, nodejs: node,
  perl: { info: [...helpVersion, "-h", "-v"], script: "file", endOptions: true },
  ruby: { info: [...helpVersion, "-h", "-v"], script: "file", endOptions: true },
  osascript: { info: [], script: "file", endOptions: true },
  php: { info: [...helpVersion, "-h", "-v"], script: "php" },
  lua: { info: ["-v"], script: "file", endOptions: true },
  tclsh: { info: [], script: "file" },
  Rscript: { info: helpVersion, script: "file" },
  swift: { info: [...helpVersion, "-help", "-version"], script: "swift" },
  deno: { info: [...helpVersion, "-h", "-V"], script: "javascript" },
  bun: { info: [...helpVersion, "-h", "-v"], script: "javascript" },
  npx: { info: helpVersion }, bunx: { info: [] }, uvx: { info: ["--help", "-h"] },
  npm: { info: [...helpVersion, "-v"], ordinaryVerbs: [...packageScripts, "t", "tst"] },
  pnpm: { info: [...helpVersion, "-v"], ordinaryVerbs: packageScripts },
  yarn: { info: [...helpVersion, "-v"], ordinaryVerbs: packageScripts },
  pipx: { info: helpVersion, ordinaryVerbs: ["list", "environment", "completions"] },
  git: { info: helpVersion },
  awk, gawk: awk, mawk: awk, nawk: awk, sed, gsed: sed, make, gmake: make,
  busybox: { info: ["--help"], acceptsArgs: ([applet]) => busyboxApplets.has(applet ?? ""), stdinIsData: true },
};

/** Keep unrelated names literal. Only known families may take numeric version suffixes. */
export function shellProgramFamily(name: string, shells: ReadonlySet<string>): string {
  const family = /^([a-zA-Z]+)-?\d+(?:\.\d+)*[tm]?$/u.exec(name)?.[1];
  return family && (Object.hasOwn(policies, family) || shells.has(family)) ? family : name;
}

/** Resolve by basename in the caller. The literal program word still participates in the signed argv match. */
export function shellProgramPolicy(family: string, verb: string | undefined): ProgramPolicy | undefined {
  if (!Object.hasOwn(policies, family)) return undefined;
  const policy = policies[family]!;
  // Git's per-call config is a global option. A literal subcommand already selected is ordinary Git policy.
  if (verb && (family === "git" ? /^[a-z][a-z0-9-]*$/u.test(verb) : policy.ordinaryVerbs?.includes(verb))) {
    return undefined;
  }
  return policy;
}

/** Recognize a filename syntactically; the existing policy governs what files the process can actually open. */
function localFile(word: string | undefined): word is string {
  if (!word || /^[-+@:]|^[a-z][a-z0-9+.-]*:/iu.test(word)) return false;
  const path = posix.normalize(word);
  return !/^\/(?:dev|proc)(?:\/|$)/u.test(path);
}

export function ordinaryProgramArgs(policy: ProgramPolicy, words: readonly string[], piped = false): boolean {
  const first = words[1];
  if (words.length === 2 && first !== undefined && policy.info.includes(first)) return !piped;
  if (piped && !policy.stdinIsData) return false;
  if (policy.acceptsArgs) return policy.acceptsArgs(words.slice(1));
  if (!policy.script) return false;
  const endOptions = policy.endOptions && first === "--";
  const run = policy.script === "javascript" && first === "run";
  const file = words[endOptions || run ? 2 : 1];
  if (!localFile(file)) return false;
  switch (policy.script) {
    case "node":
      if (/^(?:\.{1,2}\/|\/)|\.[cm]?[jt]s$/u.test(file)) return true;
      // For an extensionless nested path, keep the earlier review of option-shaped trailing words.
      return file.includes("/") && words.slice(2).every(word => !word.startsWith("-"));
    case "javascript":
      // A bare name may be a package script or subcommand. Require an explicit local file for these dispatchers.
      return /^(?:\.{1,2}\/|\/)/u.test(file) && /\.[cm]?[jt]sx?$/u.test(file);
    case "swift":
      return file.endsWith(".swift") && !words.slice(2).some(word => word.startsWith("@"));
    case "php":
      // C2 also required exact review for a short run-code switch appearing after a PHP script.
      return !words.slice(2).some(word => /^-[^-]*r/u.test(word));
    case "file":
      return true;
  }
}
