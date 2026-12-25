import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";

/**
 * The settings of a project for Prettier, as words for its command. Prettier itself never reads them from the folder: a
 * setting may name a program, and an AI can write there. So AMC takes the plain ones of this list, once, when the person
 * saves the hook, and the signed hook holds them.
 */
type Kind = { readonly flag: string; readonly number: true } | { readonly flag: string; readonly words: readonly string[] } | { readonly yes?: string; readonly no?: string };
const KNOWN: Readonly<Record<string, Kind>> = {
  printWidth: { flag: "--print-width", number: true },
  tabWidth: { flag: "--tab-width", number: true },
  useTabs: { yes: "--use-tabs" },
  semi: { no: "--no-semi" },
  singleQuote: { yes: "--single-quote" },
  jsxSingleQuote: { yes: "--jsx-single-quote" },
  quoteProps: { flag: "--quote-props", words: ["as-needed", "consistent", "preserve"] },
  trailingComma: { flag: "--trailing-comma", words: ["none", "es5", "all"] },
  bracketSpacing: { no: "--no-bracket-spacing" },
  bracketSameLine: { yes: "--bracket-same-line" },
  singleAttributePerLine: { yes: "--single-attribute-per-line" },
  vueIndentScriptAndStyle: { yes: "--vue-indent-script-and-style" },
  arrowParens: { flag: "--arrow-parens", words: ["always", "avoid"] },
  proseWrap: { flag: "--prose-wrap", words: ["always", "never", "preserve"] },
  htmlWhitespaceSensitivity: { flag: "--html-whitespace-sensitivity", words: ["css", "strict", "ignore"] },
  endOfLine: { flag: "--end-of-line", words: ["lf", "crlf", "cr", "auto"] }
};
const LARGEST = 64 * 1024;

function wordsFor(kind: Kind, value: unknown): readonly string[] | null {
  if ("number" in kind) return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1000 ? [kind.flag, String(value)] : null;
  if ("flag" in kind) return typeof value === "string" && kind.words.includes(value) ? [kind.flag, value] : null;
  if (typeof value !== "boolean") return null;
  const word = value ? kind.yes : kind.no;
  return word === undefined ? [] : [word];
}

/** In the order in which Prettier looks. The first file that has settings counts. */
const FILES = ["package.json", ".prettierrc", ".prettierrc.json", ".prettierrc.yaml", ".prettierrc.yml"];
function read(workspace: string, name: string): unknown {
  try {
    const path = join(workspace, name), file = lstatSync(path);
    if (!file.isFile() || file.size > LARGEST) return undefined;
    const text = readFileSync(path, "utf8");
    return name === "package.json" ? (JSON.parse(text) as { prettier?: unknown } | null)?.prettier : YAML.parse(text, { maxAliasCount: 0 }) as unknown;
  } catch { return undefined; } // not there, or not readable as plain data
}

export interface PrettierSettings { readonly file: string; readonly words: readonly string[]; readonly used: readonly string[]; readonly left: readonly string[] }
export function prettierSettings(workspace: string): PrettierSettings | null {
  for (const file of FILES) {
    const settings = read(workspace, file);
    if (settings === undefined || settings === null) continue;
    if (typeof settings !== "object" || Array.isArray(settings)) return null; // the name of a package: a program
    const found = Object.entries(settings).filter(([name]) => name !== "$schema").map(([name, value]) => ({ name, words: Object.hasOwn(KNOWN, name) ? wordsFor(KNOWN[name]!, value) : null }));
    const used = found.filter(({ words }) => words !== null);
    const left = found.filter(({ words }) => words === null).map(({ name }) => Object.hasOwn(KNOWN, name) || ["overrides", "plugins", "parser"].includes(name) ? name : "others");
    return { file, words: used.flatMap(({ words }) => words!), used: used.map(({ name }) => name), left: [...new Set(left)] };
  }
  return null;
}
