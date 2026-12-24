import chalk from "chalk";

/**
 * Four colours for code in a terminal: words of the language, texts, numbers and remarks. It looks at one line at a time
 * and does not understand a language, so an odd line gets a wrong colour and never a wrong letter.
 */
interface Family { readonly words: ReadonlySet<string>; readonly remark: string; readonly anyCase?: true }

const set = (words: string): ReadonlySet<string> => new Set(words.split(" "));
const CURLY: Family = {
  remark: String.raw`\/\/.*|\/\*.*?(?:\*\/|$)|^\s*\*(?=[\s/]|$).*`,
  words: set("abstract any as async await bool boolean break byte case catch chan char class const constructor continue crate debugger default defer delete do double else "
    + "enum export extends extern false final finally float fn for from func function get go goto guard if impl implements import in include inline instanceof int interface "
    + "internal is let long loop map match mod module mut namespace new nil null number object of operator override package private protected protocol pub public range "
    + "readonly record ref return select self set short signed sizeof static string struct super switch template this throw throws trait true try type typedef typeof "
    + "undefined union unsafe unsigned use using val var virtual void volatile when where while with yield")
};
const HASH: Family = {
  remark: "#.*",
  words: set("False None True alias and as assert async await begin break case class continue def del do elif else elsif end ensure except false finally for from global if import "
    + "in is lambda match module next nil nonlocal not null or pass raise require rescue return self super then true try unless until when while with yield")
};
const SHELL: Family = {
  remark: String.raw`(?<!\S)#.*`,
  words: set("case cd do done echo elif else esac exit export fi for function if in local read return set shift source sudo then unset until while")
};
const SQL: Family = {
  remark: String.raw`--.*|\/\*.*?(?:\*\/|$)`, anyCase: true,
  words: set("add all alter and as asc begin between by case check column commit constraint create cross default delete desc distinct drop else end exists foreign from full group "
    + "having in index inner insert into is join key left like limit not null offset on or order outer primary references returning right rollback select set table then "
    + "transaction union unique update using values view when where with")
};
const NAMES: readonly (readonly [Family, string])[] = [
  [CURLY, "c c++ cc cpp cs csharp css dart go golang h hpp java javascript js json json5 jsonc jsx kotlin kt less mjs php rs rust scala scss swift ts tsx typescript"],
  [HASH, "conf dockerfile ini make makefile py python python3 r rb ruby toml yaml yml"],
  [SHELL, "bash console fish powershell ps1 pwsh sh shell shellscript zsh"],
  [SQL, "mysql pgsql postgres postgresql sql sqlite"]
];
const FAMILIES: ReadonlyMap<string, Family> = new Map(NAMES.flatMap(([family, names]) => names.split(" ").map(name => [name, family] as const)));
const PIECES: ReadonlyMap<Family, RegExp> = new Map([CURLY, HASH, SHELL, SQL].map(family => [family, new RegExp([
  `(?<remark>${family.remark})`,
  String.raw`(?<text>"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60)`,
  String.raw`(?<number>(?<![\w$])(?:0x[\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)(?![\w$]))`,
  String.raw`(?<word>[A-Za-z_$][\w$]*)`
].join("|"), "g")]));
/** A longer line is data and no code for reading. */
const LONGEST = 2000;

/** One line of code in colours. `label` is what stands behind the frame, such as "ts" or "python title=...". */
export function colourCode(line: string, label: string): string {
  const family = FAMILIES.get(/^[^\s{,:]*/.exec(label.trim())![0].toLowerCase());
  if (family === undefined || line.length > LONGEST) return chalk.cyan(line);
  return line.replace(PIECES.get(family)!, (piece: string, ...rest: unknown[]) => {
    const { remark, text, number } = rest.at(-1) as Record<string, string | undefined>;
    if (remark !== undefined) return chalk.gray(piece);
    if (text !== undefined) return chalk.green(piece);
    if (number !== undefined) return chalk.yellow(piece);
    return family.words.has(family.anyCase ? piece.toLowerCase() : piece) ? chalk.magenta(piece) : piece;
  });
}
