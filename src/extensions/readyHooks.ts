import { constants, accessSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { hookChildPath, outsideHookWorkspace } from "./nativeCommandHookArgv.js";
import { prettierSettings } from "./prettierSettings.js";

/**
 * The two hooks that AMC writes itself (hookForm.ts). They are for `sh`, because somebody with the Mac app may have no
 * `node`, and they read the files of a call from AMC_HOOK_FILES (hookFiles.ts).
 */
export interface ReadyHook { readonly name: string; readonly event: "PreToolUse" | "PostToolUse"; readonly matcher: string; readonly why: string; readonly script: string }

/** One word for `sh`, whatever stands in it. */
const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * Programs that put a file in order. Each runs with the person's rights outside the fence, on files that an AI wrote, and
 * the AI may write their settings as well. So only those are here that take no code from the folder, neither as settings
 * nor as an addition that the settings name. That is why these are missing: ESLint and others whose settings are programs,
 * and Black, whose settings may move the store that it loads as Python objects.
 */
interface Formatter { readonly endings: readonly string[]; readonly words: readonly string[]; readonly needs?: string; readonly note?: string }
const FORMATTERS: Readonly<Record<string, Formatter>> = {
  gofmt: { endings: ["go"], words: ["-w"] },
  // Without its store: the settings in the folder could move that to any place.
  ruff: { endings: ["py", "pyi"], words: ["format", "--no-cache", "--quiet"] },
  shfmt: { endings: ["sh", "bash"], words: ["-w"] },
  "clang-format": { endings: ["c", "h", "cc", "cpp", "cxx", "hh", "hpp", "hxx", "m", "mm"], words: ["-i"] },
  prettier: { endings: ["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "json", "css", "scss", "less", "html", "vue", "md", "yaml", "yml"],
    words: ["--no-config", "--no-editorconfig", "--write"], needs: "node",
    note: "Prettier uses its own usual settings here, not the ones of this folder. Its settings can be a program, and an AI could write it." }
};
export interface FoundFormatter { readonly name: string; readonly path: string; readonly endings: readonly string[]; readonly note: string | null }

/** Where people put such programs. An app that somebody opens with a click often knows none of these folders. */
const usualFolders = (): readonly string[] => ["/opt/homebrew/bin", "/usr/local/bin", ...[["go", "bin"], [".local", "bin"], [".cargo", "bin"]].map(parts => join(homedir(), ...parts))];
function find(name: string, workspace: string): string | null {
  for (const folder of hookChildPath(workspace, [process.env.PATH ?? "", ...usualFolders()].join(delimiter)).split(delimiter).filter(Boolean)) {
    const path = join(folder, name);
    try {
      if (outsideHookWorkspace(workspace, path) === null || !statSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path; // the name in the folder, not what it leads to: it stays the same when the program gets newer
    } catch { /* not in this one */ }
  }
  return null;
}
/** What the form says about the settings of the folder. */
function settingsNote(workspace: string, usual: string): string {
  const found = prettierSettings(workspace);
  if (found === null || found.used.length === 0) return usual;
  return `Prettier gets the settings that stand in ${found.file} now: ${found.used.join(", ")}.${
    found.left.length > 0 ? ` It does not get: ${found.left.join(", ")}.` : ""} After you change them, make this hook again.`;
}
/** The ones that stand on this computer, outside the folder. */
export function formattersHere(workspace: string): readonly FoundFormatter[] {
  return Object.entries(FORMATTERS).flatMap(([name, { endings, needs, note }]) => {
    const path = needs !== undefined && find(needs, workspace) === null ? null : find(name, workspace);
    return path === null ? [] : [{ name, path, endings, note: note === undefined ? null : settingsNote(workspace, note) }];
  });
}

/** Runs the program on each file of the call that it knows. One file that it cannot read does not stop the others. */
export function formatHook({ name, path }: Pick<FoundFormatter, "name" | "path">, workspace: string): ReadyHook {
  const { endings, words: usual, needs } = FORMATTERS[name]!, words = name === "prettier" ? [...usual.slice(0, -1), ...prettierSettings(workspace)?.words ?? [], ...usual.slice(-1)] : usual, beside = needs === undefined ? null : find(needs, workspace);
  return { name: `format-${name}`, event: "PostToolUse", matcher: "fs.write|fs.edit|apply_patch", why: `Puts each changed file in order with ${name}.`, script: `# AMC wrote this. After the AI changed files, ${name} puts them in order.
# AMC_HOOK_FILES holds their full paths, one on each line.
${beside === null ? "" : `PATH=${quoted(beside.slice(0, -needs!.length - 1))}:"$PATH"; export PATH\n`}printf '%s\\n' "$AMC_HOOK_FILES" | {
  failed=0
  while IFS= read -r file; do
    case "$file" in
      ${endings.map(ending => `*.${ending}`).join("|")}) ${quoted(path)} ${words.join(" ")} "$file" </dev/null || failed=1 ;;
    esac
  done
  exit "$failed"
}
` };
}

/** The tools that name a file, and the ones that take a command. */
const KEEP_FROM = "fs.read|fs.write|fs.edit|apply_patch|ls|glob|grep|bash|job_start|terminal_open|terminal_send";
/** Letters are compared small, because a Mac and Windows take `.ENV` for `.env`. */
const small = (name: string): string => name.toLowerCase();
/** The name with every run of letters in quotes, so that only the stars keep a meaning. */
const pattern = (name: string): string => small(name).split("*").map(part => part === "" ? "" : quoted(part)).join("*");

/**
 * Refuses a call that names one of these files. A name without a slash counts in every folder, one with a slash from the
 * folder of the chat on, and both with everything below them. A command is refused when the name stands in it.
 */
export function keepAwayHook(names: readonly string[]): ReadyHook {
  const inPath = names.flatMap(name => { const one = `${name.includes("/") ? "" : "*"}/${pattern(name)}`; return [one, `${one}/*`]; });
  const inCommand = names.map(name => `*${pattern(name.replace(/^\*+|\*+$/g, ""))}*`);
  return { name: "keep-away", event: "PreToolUse", matcher: KEEP_FROM, why: `Keeps the AI away from: ${names.join(", ")}`, script: `# AMC wrote this. It refuses an action of the AI that names one of these files: ${names.join(", ")}
# Code 2 refuses. The first line of the error output is the reason that the AI reads.
LC_ALL=C; export LC_ALL
no() { echo "$1" >&2; exit 2; }
small() { tr 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' 'abcdefghijklmnopqrstuvwxyz'; }
action=$(cat | small) || no "The hook could not read the action."
if [ -n "\${AMC_HOOK_FILES+set}" ]; then
  folder=$(printf '%s' "$AMC_WORKSPACE" | small)
  printf '%s\\n' "$AMC_HOOK_FILES" | small | {
    while IFS= read -r file; do
      case "$file" in "$folder"/*) ;; *) no "The hook could not tell where this file stands." ;; esac
      case "/\${file#"$folder"/}" in
        ${inPath.join("|")}) no "A person keeps this file away from you." ;;
      esac
    done
    exit 0
  }
  exit $?
fi
# An action without files, such as a command.
case "$action" in *'"tool_input_truncated":true'*) no "This is too long for the hook to read." ;; esac
case "\${action#*'"tool_input":'}" in
  ${inCommand.join("|")}) no "A person keeps a file away from you that this names." ;;
esac
exit 0
` };
}
