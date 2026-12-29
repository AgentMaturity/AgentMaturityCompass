import { constants, accessSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { hookChildPath, outsideHookWorkspace } from "./nativeCommandHookArgv.js";
import { KEEP_AWAY } from "./nativeCommandHookConfig.js";
import { PRETTIER_PROGRAM } from "./prettierHook.js";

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
interface Formatter { readonly endings: readonly string[]; readonly words: readonly string[]; readonly needs?: string; readonly note?: string; readonly program?: string }
const FORMATTERS: Readonly<Record<string, Formatter>> = {
  gofmt: { endings: ["go"], words: ["-w"] },
  // Without its store: the settings in the folder could move that to any place.
  ruff: { endings: ["py", "pyi"], words: ["format", "--no-cache", "--quiet"] },
  shfmt: { endings: ["sh", "bash"], words: ["-w"] },
  "clang-format": { endings: ["c", "h", "cc", "cpp", "cxx", "hh", "hpp", "hxx", "m", "mm"], words: ["-i"] },
  prettier: { endings: ["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "json", "css", "scss", "less", "html", "vue", "md", "yaml", "yml"],
    words: [], needs: "node", program: PRETTIER_PROGRAM,
    note: "Prettier uses the plain settings of your project. It never loads an addition (plugin) that they name, because an AI could have written it. When the settings are a program, the files stay as they are, and the hook says so." }
};
export interface FoundFormatter { readonly name: string; readonly path: string; readonly endings: readonly string[]; readonly note: string | null }

/** Where people put such programs. An app that somebody opens with a click often knows none of these folders. `home`: the home folder by another of its names. */
export const usualFolders = (home = homedir()): readonly string[] => ["/opt/homebrew/bin", "/usr/local/bin", ...[["go", "bin"], [".local", "bin"], [".cargo", "bin"]].map(parts => join(home, ...parts))];
/** Whether a hook can take the copy of a program at this path. Without it every copy outside the folder serves. */
type Serves = (path: string) => boolean;
/** The first copy that serves, in the folders of PATH and then in the usual ones. */
function find(name: string, workspace: string, serves?: Serves): string | null {
  for (const folder of hookChildPath(workspace, [process.env.PATH ?? "", ...usualFolders()].join(delimiter)).split(delimiter).filter(Boolean)) {
    const path = join(folder, name);
    try {
      if (outsideHookWorkspace(workspace, path) === null || !statSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      if (serves?.(path) === false) continue;
      return path; // the name in the folder, not what it leads to: it stays the same when the program gets newer
    } catch { /* not in this one */ }
  }
  return null;
}
/**
 * What the ready hook for this one starts, by whole paths: the program itself, then the one that it needs to run. Null
 * for one that has no copy here that serves.
 */
export function formatterPrograms({ name }: Pick<FoundFormatter, "name">, workspace: string, serves?: Serves): readonly (string | null)[] {
  const { needs } = FORMATTERS[name]!;
  return [name, ...(needs === undefined ? [] : [needs])].map(one => find(one, workspace, serves));
}
/** The ones that stand on this computer, outside the folder. `serves`: only with copies that it takes. */
export function formattersHere(workspace: string, serves?: Serves): readonly FoundFormatter[] {
  return Object.entries(FORMATTERS).flatMap(([name, { endings, note }]) => {
    const [path, ...needed] = formatterPrograms({ name }, workspace, serves);
    return path === null || path === undefined || needed.includes(null) ? [] : [{ name, path, endings, note: note ?? null }];
  });
}

/**
 * The first lines of a hook that counts in all folders. Each start is in another folder, so the script itself looks where
 * its programs stand. It goes the way to each program name by name and reads every link on it. Before each name it asks
 * whether the folder that it came to is the folder of the chat (`-ef`: the same folder on the disk). So it finds a program
 * inside under every spelling of that folder, such as other capitals, and also a link inside that leads out again, as
 * `wayOf` in personHooks.ts does. Then it starts nothing: the script ends with code 2, and the line is its reason. A place
 * that it cannot find out ends it the same way, and so does a shell that does not know `-ef`.
 */
const outsideTheFolder = (programs: readonly string[]): string => `# This hook counts in all folders. So its programs, and every link on the way to them, must stand outside the folder where the AI works.
no() { printf '%s\\n' "$1" >&2; exit 2; }
command -v readlink >/dev/null 2>&1 || no "This hook did not find the command readlink, so it started nothing. On most computers it stands in /usr/bin, and AMC's PATH has to name that folder."
[ "$AMC_WORKSPACE" -ef "$AMC_WORKSPACE" ] || no "This hook did not find the folder where the AI works, so it started nothing."
for program in ${programs.map(quoted).join(" ")}; do
  at= rest=$program links=0
  while [ -n "$rest" ]; do
    [ "\${at:-/}" -ef "$AMC_WORKSPACE" ] && no "$program stands in the folder where the AI works or is reached through it, so an AI could change it. This hook started nothing. On the page Hooks a person can switch these hooks off here."
    rest=\${rest#/}; name=\${rest%%/*}; rest=\${rest#"$name"}
    case "$name" in ''|.) continue ;; ..) at=\${at%/*}; continue ;; esac
    if [ -L "$at/$name" ]; then
      links=$((links + 1))
      next=$(readlink "$at/$name") && [ "$links" -le 40 ] || no "This hook could not find out where $program stands, so it started nothing. On the page Hooks a person can switch it off."
      case "$next" in /*) at= ;; *) next=/$next ;; esac
      rest=$next$rest
    else
      at=$at/$name
    fi
  done
  [ -e "$at" ] || no "This hook did not find $program, so it started nothing. Install it there again, or switch this hook off on the page Hooks."
done
`;

/**
 * Runs the program on each file of the call that it knows. One file that it cannot read does not stop the others.
 * `serves`: for a hook that counts in all folders, which copies of a program it takes.
 */
export function formatHook({ name, path }: Pick<FoundFormatter, "name" | "path">, workspace: string, serves?: Serves): ReadyHook {
  const { endings, words, needs, program } = FORMATTERS[name]!, beside = formatterPrograms({ name }, workspace, serves)[1] ?? null, programs = beside === null ? [path] : [path, beside];
  return { name: `format-${name}`, event: "PostToolUse", matcher: "fs.write|fs.edit|apply_patch", why: `Puts each changed file in order with ${name}.`, script: `# AMC wrote this. After the AI changed files, ${name} puts them in order.
# AMC_HOOK_FILES holds their full paths, one on each line.
${serves === undefined ? "" : outsideTheFolder(programs)}${beside === null ? "" : `PATH=${quoted(beside.slice(0, -needs!.length - 1))}:"$PATH"; export PATH\n`}${program !== undefined ? `exec node -e ${quoted(program)} ${quoted(path)} ${quoted(endings.join("|"))}\n` : `printf '%s\\n' "$AMC_HOOK_FILES" | {
  failed=0
  while IFS= read -r file; do
    case "$file" in
      ${endings.map(ending => `*.${ending}`).join("|")}) ${quoted(path)} ${words.join(" ")} "$file" </dev/null || failed=1 ;;
    esac
  done
  exit "$failed"
}
`}` };
}

/** Letters are compared small, because a Mac and Windows take `.ENV` for `.env`. */
const small = (name: string): string => name.toLowerCase();
/** The name with every run of letters in quotes, so that only the stars keep a meaning. */
const pattern = (name: string): string => small(name).split("*").map(part => part === "" ? "" : quoted(part)).join("*");

/**
 * Refuses a call that names one of these files. A name without a slash counts in every folder, one with a slash from the
 * folder of the chat on, or from a folder beside it that an owner opened, and both with everything below them. A command, and
 * a call of a tool program, is refused when the name stands in it. A call about files that AMC cannot tell is refused too, and
 * so is work for another AI program, because that opens files by itself.
 */
export function keepAwayHook(names: readonly string[]): ReadyHook {
  const inPath = names.flatMap(name => { const one = `${name.includes("/") ? "" : "*"}/${pattern(name)}`; return [one, `${one}/*`]; });
  const inCommand = names.map(name => `*${pattern(name.replace(/^\*+|\*+$/g, ""))}*`);
  return { name: "keep-away", event: "PreToolUse", matcher: KEEP_AWAY, why: `Keeps the AI away from: ${names.join(", ")}`, script: `# AMC wrote this. It refuses an action of the AI that names one of these files: ${names.join(", ")}
# Code 2 refuses. The first line of the error output is the reason that the AI reads.
LC_ALL=C; export LC_ALL
no() { echo "$1" >&2; exit 2; }
small() { tr 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' 'abcdefghijklmnopqrstuvwxyz'; }
action=$(cat | small) || no "The hook could not read the action."
if [ -n "\${AMC_HOOK_FILES+set}" ]; then
  folder=$(printf '%s' "$AMC_WORKSPACE" | small)
  printf '%s\\n' "$AMC_HOOK_FILES" | small | {
    while IFS= read -r file; do
      case "$file" in "$folder"/*) file=\${file#"$folder"/} ;; */./*) file=\${file#*/./} ;; *) no "The hook could not tell where this file stands." ;; esac
      case "/$file" in
        ${inPath.join("|")}) no "A person keeps this file away from you." ;;
      esac
    done
    exit 0
  }
  exit $?
fi
case "\${action%%'"tool_input":'*}" in
  *'"tool_name":"acp_delegate"'*) no "Another AI program would open files here by itself, and a person keeps files away." ;;
  *'"tool_name":"fs.'*|*'"tool_name":"apply_patch"'*|*'"tool_name":"ls"'*|*'"tool_name":"glob"'*|*'"tool_name":"grep"'*|*'"tool_name":"folder_read"'*) no "The hook could not tell which file this is. Name a file by its place in the folder." ;;
esac
# An action without files, such as a command or a call of a tool program.
case "$action" in *'"tool_input_truncated":true'*) no "This is too long for the hook to read." ;; esac
case "\${action#*'"tool_input":'}" in
  ${inCommand.join("|")}) no "A person keeps a file away from you that this names." ;;
esac
exit 0
` };
}
