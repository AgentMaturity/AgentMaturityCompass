// Code in colours, as part of an answer. coloured("const a = 1;", "js") gives pieces made with html`…`: put together they
// are the same text, letter for letter. It marks words, quotes, numbers and comments, and understands nothing else.
// An unknown language, or a very long text, stays as it is.
import { html } from "./html.js";

const LONGEST = 40_000; // characters

/* A family is one pattern with named parts, tried in this order at every place of the text:
     c a comment   s a text in quotes   m a mark: a tag, a variable, a switch   n a number   w a word
   Every part takes what it can and never has to give up at the end of a text, so a quote without an end costs no time. */
const NUMBER = String.raw`(?<n>\d[\w.]*)`;
const WORD = String.raw`(?<w>[\p{L}_$][\p{L}\p{N}_$]*)`;
const DOUBLE = String.raw`"(?:[^"\\\n]|\\[^])*"?`, SINGLE = String.raw`'(?:[^'\\\n]|\\[^])*'?`, TICKS = String.raw`${"`"}(?:[^${"`"}\\]|\\[^])*${"`"}?`;
const C_COMMENT = String.raw`\/\/.*|\/\*[^]*?(?:\*\/|$(?![^]))`;
const HASH = String.raw`(?<!\S)#.*`; // a # inside a word is a sign: a#b
const pattern = (...parts) => new RegExp(parts.join("|"), "gmu");
const list = (text) => new Set(text.split(" "));

const FAMILIES = {
  script: { is: pattern(`(?<c>${C_COMMENT})`, `(?<s>${TICKS}|(?<!\\w)(?:${DOUBLE}|${SINGLE}))`, NUMBER, WORD),
    words: list("abstract any as async await boolean break case catch class const continue debugger declare default delete do echo else enum export extends false finally fn for foreach from function get if implements import in instanceof interface keyof let namespace never new null number object of private protected public readonly require return satisfies set static string super switch this throw true try type typeof undefined unknown use var void while with yield") },
  // Here a single quote holds one letter, and in Rust it also begins a lifetime.
  c: { is: pattern(`(?<c>${C_COMMENT})`, String.raw`(?<s>${DOUBLE}|${TICKS}|'(?:\\[^\n][^'\n]{0,8}|[^'\\\n])')`, String.raw`(?<m>^[ \t]{0,20}#\w+)`, NUMBER, WORD),
    words: list("abstract as async await bool boolean break byte case catch chan char class const constexpr continue crate default defer delete do double dyn else enum extends extern false final finally float fn for foreach from func fun go goto guard if impl implements import in inline int interface internal is let long loop map match mod move mut namespace new nil null nullptr operator override package private protected pub public range readonly record ref return sealed select self short signed sizeof static string struct super suspend switch template this throw throws trait true try type typedef typename union unsafe unsigned use using val var virtual void volatile when where while yield") },
  python: { is: pattern("(?<c>#.*)", String.raw`(?<s>[rbfuRBFU]{0,2}(?:"""[^]*?(?:"""|$(?![^]))|'''[^]*?(?:'''|$(?![^]))|${DOUBLE}|${SINGLE}))`, String.raw`(?<m>^[ \t]{0,40}@[\w.]+)`, NUMBER, WORD),
    words: list("and as assert async await break case class continue def del elif else except False finally for from global if import in is lambda match None nonlocal not or pass raise return self True try while with yield") },
  shell: { is: pattern(`(?<c>${HASH})`, String.raw`(?<s>(?<!\w)(?:"(?:[^"\\]|\\[^])*"?|'[^']*'?))`, String.raw`(?<m>\$\{[^}\n]*\}?|\$[\w@*#?!-]+|(?<!\S)--?\w[\w-]*)`, String.raw`(?<n>(?<![\w./-])\d+(?![\w./-]))`, String.raw`(?<w>[\p{L}\p{N}_.\/~+-]+)`),
    words: list("case do done elif else esac exit export fi for function if in local return select set source then until while"), first: true },
  sql: { is: pattern(String.raw`(?<c>--.*|\/\*[^]*?(?:\*\/|$(?![^])))`, `(?<s>'(?:[^']|'')*'?|"[^"\\n]*"?)`, NUMBER, WORD), upper: true,
    words: list("ADD ALL ALTER AND AS ASC BEGIN BETWEEN BY CASCADE CASE CAST CHECK COALESCE COLUMN COMMIT CONFLICT CONSTRAINT COUNT CREATE CROSS DATABASE DEFAULT DELETE DESC DISTINCT DO DROP ELSE END EXISTS FALSE FOREIGN FROM FULL FUNCTION GRANT GROUP HAVING IF ILIKE IN INDEX INNER INSERT INTERVAL INTO IS JOIN KEY LEFT LIKE LIMIT MAX MIN NOT NULL OFFSET ON OR ORDER OUTER OVER PARTITION PRIMARY REFERENCES RETURNING RIGHT ROLLBACK SELECT SET SUM TABLE THEN TRIGGER TRUE UNION UNIQUE UPDATE USING VALUES VIEW WHEN WHERE WITH") },
  data: { is: pattern(String.raw`(?<c>${HASH}|(?<!\S)(?:\/\/.*|\/\*[^]*?(?:\*\/|$(?![^]))))`, `(?<s>(?<!\\w)(?:${DOUBLE}|${SINGLE}))`, NUMBER, String.raw`(?<w>[\p{L}_$][\p{L}\p{N}_$.\/-]*)`),
    words: list("true false null yes no on off"), name: { s: /[ \t]{0,20}[:=]/yu, w: /[ \t]{0,20}(?:=|:(?=\s|$(?![^])))/yu } },
  markup: { is: pattern(String.raw`(?<c><!--[^]*?(?:-->|$(?![^])))`, String.raw`(?<m><[\/!?]?[\p{L}][\p{L}\p{N}:._-]*|\/?>)`, String.raw`(?<s>(?<==)(?:"[^"]*"?|'[^']*'?))`, String.raw`(?<w>[\p{L}@:_][\p{L}\p{N}:@._-]*)`),
    words: list(""), name: { w: /=["']/yu }, named: "w" },
  style: { is: pattern(String.raw`(?<c>\/\*[^]*?(?:\*\/|$(?![^])))`, `(?<s>${DOUBLE}|${SINGLE})`, String.raw`(?<m>@[\w-]+|--[\w-]+|\$[\w-]+)`, String.raw`(?<n>#[\da-fA-F]{3,8}(?![\w-])|\d[\w.%]*)`, String.raw`(?<w>[\p{L}_-][\p{L}\p{N}_-]*)`),
    words: list("important"), name: { w: /[ \t]{0,20}:(?=[ \t])/yu }, named: "w" },
  changes: { is: pattern(String.raw`(?<c>^(?:diff|index|---|\+\+\+|new file|deleted file) .*)`, String.raw`(?<s>^\+.*)`, String.raw`(?<m>^-.*)`, String.raw`(?<w>^@@.*@@)`), words: undefined }
};

const NAMES = {
  script: "js javascript jsx mjs cjs node ts typescript tsx mts cts php", c: "c h cpp c++ cc hpp cs c# csharp java kotlin kt go golang rust rs swift scala dart",
  python: "py python python3 pyi", shell: "sh bash zsh shell console terminal fish powershell ps1 dockerfile", sql: "sql mysql psql postgres postgresql sqlite plsql",
  data: "json jsonc json5 jsonl yaml yml toml ini env properties", markup: "html htm xml svg vue xhtml rss", style: "css scss less", changes: "diff patch"
};
const familyOf = new Map(Object.entries(NAMES).flatMap(([family, names]) => names.split(" ").map((name) => [name, FAMILIES[family]])));

const at = (rule, text, place) => {
  if (!rule) return false;
  rule.lastIndex = place;
  return rule.test(text);
};
/** The word that a line of a terminal begins with is the command. */
const isCommand = (text, place) => /(?:^|[\n|&;(])[ \t]{0,8}(?:[$%>] )?$/.test(text.slice(Math.max(0, place - 12), place));

/** The colour of a piece: the name of its class in answer.css, or nothing. */
function kindOf(kind, piece, text, from, { words, name, named = "m", upper, first }) {
  if (name && at(name[kind], text, from + piece.length)) return named;
  if (kind !== "w" || !words) return kind;
  return words.has(upper ? piece.toUpperCase() : piece) || (first && isCommand(text, from)) ? "w" : "";
}

/**
 * @param {string} text
 * @param {string} language as the AI wrote it behind the three signs
 * @returns {unknown[]} pieces for a hole of html`…`
 */
export function coloured(text, language) {
  const family = familyOf.get(language.toLowerCase());
  if (!family || text.length > LONGEST) return [text];
  const pieces = [];
  let done = 0;
  for (const { 0: piece, index, groups } of text.matchAll(family.is)) {
    const kind = kindOf(Object.keys(groups).find((name) => groups[name] !== undefined), piece, text, index, family);
    if (!kind || !piece) continue;
    if (index > done) pieces.push(text.slice(done, index));
    pieces.push(html`<span class="k-${kind}">${piece}</span>`);
    done = index + piece.length;
  }
  return [...pieces, text.slice(done)];
}
