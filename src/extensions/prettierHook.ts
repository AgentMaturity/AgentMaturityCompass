/**
 * The program inside the ready hook for Prettier (readyHooks.ts). It takes the settings of the project, because Prettier
 * without them changes files to another style than the project has.
 *
 * An AI can write these settings, and Prettier would load every addition that they name. So this program reads them once,
 * takes only the plain values that it knows, and hands them to Prettier through its input: no file stands between the check
 * and the use. Additions stay out. Where the settings are a program, or count for one folder only, the file stays as it is,
 * and a sentence says so. `.editorconfig` holds only values, so Prettier reads it itself.
 */
export const PRETTIER_PROGRAM = String.raw`
const { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } = require("node:fs"), { dirname, join } = require("node:path"), { spawnSync } = require("node:child_process");
const [prettier, endings] = process.argv.slice(1);
const KNOWN = new Set(["printWidth", "tabWidth", "useTabs", "semi", "singleQuote", "quoteProps", "jsxSingleQuote", "trailingComma", "bracketSpacing", "objectWrap",
  "bracketSameLine", "jsxBracketSameLine", "arrowParens", "proseWrap", "htmlWhitespaceSensitivity", "vueIndentScriptAndStyle", "endOfLine",
  "embeddedLanguageFormatting", "singleAttributePerLine", "experimentalTernaries", "experimentalOperatorPosition"]);
// In the order in which Prettier looks in each folder.
const PROGRAMS = ["js", "ts", "mjs", "mts", "cjs", "cts"];
const NAMES = ["package.json", "package.yaml", ".prettierrc", ...["json", "yaml", "yml", "json5", ...PROGRAMS].map(end => ".prettierrc." + end),
  ...PROGRAMS.map(end => "prettier.config." + end), ".prettierrc.toml"];
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const plain = options => Object.fromEntries(Object.entries(isObject(options) ? options : {}).filter(([key, value]) => KNOWN.has(key) && ["string", "number", "boolean"].includes(typeof value)));
const byName = names => names === undefined || [names].flat().every(name => typeof name === "string" && !name.includes("/"));

/** One value on each line, as most of these files are written. */
function lines(text) {
  return Object.fromEntries(text.split(/\r?\n/).filter(line => !/^\s*(?:#.*)?$|^---\s*$/.test(line)).map(line => {
    const found = /^(\w+):\s+("[^"\\]*"|'[^']*'|[\w.-]+)\s*(?:#.*)?$/.exec(line);
    if (found === null) throw new Error("form");
    const [, key, value] = found;
    return [key, /^["']/.test(value) ? value.slice(1, -1) : value === "true" || value === "false" ? value === "true" : /^\d+$/.test(value) ? Number(value) : value];
  }));
}
function read(name, text) {
  if (name === "package.json") return JSON.parse(text).prettier;
  if (name === "package.yaml") { if (/^prettier:/m.test(text)) throw new Error("form"); return undefined; }
  if (/(?:rc|\.json|\.ya?ml)$/.test(name)) { try { return JSON.parse(text); } catch { return lines(text); } }
  throw new Error("form");
}
/** The settings for a file, and the reason when Prettier has some that AMC does not take over. */
function settingsFor(file) {
  for (let folder = dirname(file); ; folder = dirname(folder)) {
    for (const name of NAMES) {
      const path = join(folder, name);
      try {
        const info = lstatSync(path, { throwIfNoEntry: false });
        if (!info) continue;
        if (!info.isFile()) throw new Error("file");
        const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        let found;
        try {
          const opened = fstatSync(fd);
          if (!opened.isFile() || info.dev !== opened.dev || info.ino !== opened.ino) throw new Error("file");
          found = read(name, readFileSync(fd, "utf8"));
        } finally { closeSync(fd); }
        if (found === undefined) continue;
        const overrides = isObject(found) ? found.overrides ?? [] : null;
        if (Array.isArray(overrides) && overrides.every(one => isObject(one) && byName(one.files) && byName(one.excludeFiles)))
          return { settings: { ...plain(found), overrides: overrides.map(({ files, excludeFiles, options }) => ({ files, excludeFiles, options: plain(options) })) } };
      } catch { /* said below, without a word of the file */ }
      return { refused: "The hook cannot use " + path + ": it is not a plain file, is a program, has a form that AMC does not read, or counts for one folder only. The file stays as it is." };
    }
    if (dirname(folder) === folder) return { settings: {} };
  }
}
let failed = 0;
for (const file of (process.env.AMC_HOOK_FILES ?? "").split("\n").filter(name => endings.split("|").includes(name.split(".").at(-1)))) {
  const { settings, refused } = settingsFor(file);
  if (refused !== undefined) { console.error(refused); failed = 1; continue; }
  // Prettier opens /dev/stdin by name. Give it a pipe that Linux can reopen.
  const run = spawnSync("/bin/sh", ["-c", '/bin/cat | "$@"', "sh", prettier, "--config", "/dev/stdin", "--write", file], { input: JSON.stringify(settings), stdio: ["pipe", "inherit", "inherit"] });
  if (run.status !== 0) failed = 1;
}
process.exitCode = failed;
`;
