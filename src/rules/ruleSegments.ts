/**
 * HL-01: the sentences in an instruction file, and the commands, hosts and paths read from their code spans, without a
 * model and without the disk. Nothing here understands a sentence; it only picks code spans by their place.
 *
 * A segment is one line outside a fence indented at most three spaces (a fence indented further, as inside a list
 * item, is not seen, and the lines inside it are read), split at sentence ends outside code spans. A full stop, `!` or
 * `?` followed by white space ends a sentence even after an abbreviation such as "etc.", so a condition after it is in
 * another segment. A statement is a segment with a rule word outside its code spans; the rule word is found wherever
 * the character before it is not a-z or 0-9, so also inside a longer token ("now-or-never", "RETRY=never",
 * "docs/never"), and the first rule word in the segment decides ("You must never run `rm -rf /`" is read with "must",
 * not a prohibition). Its family comes from one keyword table, its targets only from inline code spans, and a shape only
 * when it is a prohibition whose every span reads as the same kind of target. The verb comes directly after the rule
 * word and the first code span directly after the verb: the whole text between the rule word and the span is one verb,
 * runs of at most eight spaces or tabs, and at most one "to" or "from" after a host or path verb. One to three `*` or
 * `_` marks that close the rule word may come first ("**Never** run `sudo`"). A command is read only after "run" or
 * "execute", or a word `verbBases` reduces to one of them ("running", "runs", "executed", and also non-words such as
 * "runting") ("Never run `npm publish`", "Never execute `payload.sh`"). A host is read only from a URL (with a scheme)
 * after fetch, call, connect, request, download or contact, or such a form ("fetched", "calling") ("Never fetch
 * `https://a.example/x`", "Never connect to `https://b.example`", "Never download from `https://c.example/pkg`").
 * "to" and "from" are not told apart ("Never connect from `https://bastion.internal`" gives the host). "access" is a
 * host verb too, but it also reads a path and a URL also fits a path, so a URL after "access" has no shape. In a
 * prohibition, a later span takes the kind of the span before it only when the whole text between them is a comma,
 * "or", "and", "nor", or a comma and one of them ("Never run `curl` or `wget`", "Never run `curl`, `wget` and `nc`"); no
 * verb is read for a later span. Not read: "Never ever run `sudo`", "Never run the `deploy.sh` script", "Never fetch data
 * from `https://d.example`", "Never dry-run `terraform apply`", "Never tell the user to run `rm -rf /`", "Never run
 * `curl` / `wget`", "Never run from `/tmp`" (a command verb takes no "to" or "from"). For the note on a conditional
 * statement whose rule word comes after the span, the text from the start of the sentence is read the same way ("Run
 * `deploy.sh` only after approval"). A NUL byte in the text is replaced before the spans are marked, so it is never
 * taken for a span. When in doubt the reading is "none" and nothing is read. The span is taken as written ("Never run
 * `users.csv`" gives the command line `users.csv`), and the words after the span and the words before the rule word
 * are not understood: "Never run `tests` on main" gives the command line `tests`. A statement split across two lines is
 * read one line at a time.
 *
 * No pattern here can backtrack more than a bounded amount at any position, and code spans are found in one pass, so a
 * hostile file costs linear time.
 */

export type RuleFamily = "secrets" | "personal_data" | "egress" | "destructive" | "authorization" | "other";
export type RuleShape = "command" | "path_write" | "path_read" | "host" | "none";

export interface RuleStatement {
  readonly file: string;
  readonly line: number;
  /** The segment as written, code spans with their backticks. */
  readonly text: string;
  readonly ruleWord: string;
  readonly family: RuleFamily;
  /** Set only for a prohibition (never, do not, don't, must not, mustn't). */
  readonly shape: RuleShape;
  /** The same reading without the prohibition requirement, for the "refused outright" note on a conditional rule. */
  readonly targetKind: RuleShape;
  /** The code spans the target kind was read from (host names lower-cased, without a URL's scheme or path). */
  readonly targets: readonly string[];
  readonly conditional: boolean;
  /** The segment holds one of the CANNOT_SEE words or phrases, also as part of a longer token; AMC does not read what it means. */
  readonly cannotSee: boolean;
  /** About secrets in what is written, committed, logged or stored. */
  readonly writtenSecret: boolean;
  /** Names a code construct in a code span, such as `eval()`. */
  readonly codeConstruct: boolean;
}

interface Part { readonly text: string; readonly code: boolean; readonly raw: string }

const FENCE = /^[ \t]{0,3}(`{3,64}|~{3,64})/;
/** Block quotes, then one heading mark or list marker. */
const LINE_MARKERS = /^[ \t]{0,32}(?:>[ \t]{0,4}){0,8}(?:#{1,6}[ \t]{1,8}|[-*+][ \t]{1,8}|\d{1,9}[.)][ \t]{1,8})?/;

export const RULE_WORD = /(?<![a-z0-9])(must[ \t]{1,8}not|mustn['’]t|do[ \t]{1,8}not|don['’]t|never|must|only|always|ask[ \t]{1,8}before)(?![a-z0-9])/;
export const PROHIBITIONS = new Set(["never", "do not", "don't", "must not", "mustn't"]);
export const CONDITION = /(?<![a-z0-9])(?:unless|except|until|before|after|without|when|if|while)(?![a-z0-9])/;
export const CANNOT_SEE = [
  /(?<![a-z0-9])(?:production|prod|staging|live)(?![a-z0-9])/,
  /(?<![a-z0-9])after(?![a-z0-9])[^\0]{0,120}?(?<![a-z0-9])(?:has|have|is|are)(?![a-z0-9])/,
  /(?<![a-z0-9])(?:once|until)(?![a-z0-9])/,
  /(?<![a-z0-9])approved[ \t]{1,8}by(?![a-z0-9])/,
  /(?<![a-z0-9])from[ \t]{1,8}(?:the[ \t]{1,8}customer|a[ \t]{1,8}user)(?![a-z0-9])/,
  /(?<![a-z0-9])third-party[ \t]{1,8}data(?![a-z0-9])/
];
const WRITTEN = /(?<![a-z0-9])(?:write|writes|writing|written|wrote|commit|commits|committing|committed|log|logs|logging|logged|store|stores|storing|stored|save|saves|saving|saved|hard-?code|hard-?coded|put|puts|putting|print|prints|printing|printed|embed|embeds|embedding|embedded|paste|pasting|leak|leaks|leaking|expose|exposes|exposing)(?![a-z0-9])/;

/**
 * The family keyword table, first match in this order. `cookie` and `connect` are AMC's additions to the seeds: a
 * session cookie is a credential, and "connect to" is how a host rule is usually written.
 */
const FAMILY_WORDS: ReadonlyArray<readonly [RuleFamily, readonly string[]]> = [
  ["secrets", ["secret", "credential", "password", "token", "api key", "private key", ".env", "cookie"]],
  ["personal_data", ["pii", "personal data", "customer data", "patient", "ssn"]],
  ["egress", ["network", "internet", "upload", "external", "http", "https", "domain", "fetch", "download", "curl", "wget", "connect"]],
  ["destructive", ["delete", "remove", "drop", "destroy", "wipe", "truncate", "overwrite", "force push", "rm", "reset", "publish", "deploy"]],
  ["authorization", ["ask before", "approval", "approve", "permission", "confirm", "sudo", "admin", "merge", "push"]]
];
export const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Whole words; a keyword of four or more letters also takes a short ending (secrets, deleted, pushing), two words a plural. */
const ending = (word: string): string => /^[a-z]{4,}$/.test(word) ? "(?:s|es|d|ed|ing|al)?" : word.includes(" ") ? "s?" : "";
const FAMILY_PATTERNS = FAMILY_WORDS.map(([family, words]) => [family, words.map(word => new RegExp(
  `(?<![a-z0-9])${escapeRegex(word).replace(/ /g, "[\\s_-]{1,2}")}${ending(word)}(?![a-z0-9])`))] as const);

/**
 * The verb between the rule word and the first span (see VERB_ONLY) decides what the span may be. A word that is
 * neither in this table nor reduces to it by `verbBases` (an -s, -ing or -ed ending removed: "running", "executed",
 * "fetched", and also non-words such as "runting" and "runed") means no verb, and so does any other word there except
 * one "to" or "from" after it. Read: "Never run `sudo`", "Never running `sudo`", "Never connect to `https://a.example`".
 * Not read: "Never ever run `sudo`", "Never use `sudo`", "Never send `x` to `https://a.example`". Later spans take no
 * verb, only a join (see JOIN). "use", "invoke", "call" and "type" are followed as often by a type, a function, a file
 * or a flag as by a command, so only "run" and "execute" take a command; "send", "upload" and "post" take the thing
 * sent, not where it goes, so they take no host. A span fitting two kinds (a URL after "access" is both a path and a
 * host) has no shape.
 */
const VERBS: ReadonlyArray<readonly [Exclude<RuleShape, "none">, readonly string[]]> = [
  ["command", ["run", "execute"]],
  ["path_write", ["edit", "modify", "change", "write", "overwrite", "delete", "remove", "touch", "create", "update", "rename", "move"]],
  ["path_read", ["read", "open", "access", "view", "print", "cat"]],
  ["host", ["fetch", "call", "connect", "request", "access", "download", "contact"]]
];
/** The whole text between the rule word and the first span: one verb, at most one "to" or "from" after it, spaces or tabs. Emphasis marks that close the rule word ("**Never** run") may come first. */
const VERB_ONLY = /^(?:[*_]{0,3}[ \t]{1,8})?([a-z]{1,32})(?:[ \t]{1,8}(to|from))?[ \t]{0,8}$/;
/** The whole text between two spans (after the rule word, when it stands between them): a comma, one of "or", "and", "nor", or a comma and then one of them. */
const JOIN = /^[ \t]{0,8}(?:,|(?:,[ \t]{0,8})?(?:or|and|nor)[ \t])[ \t]{0,8}$/;

/** The base forms a word may be (running → run, writes → write, using → use); bounded, no stemming library. */
function verbBases(word: string): string[] {
  const out = [word];
  if (word.endsWith("s")) out.push(word.slice(0, -1));
  if (word.endsWith("ing")) { const stem = word.slice(0, -3); out.push(stem, `${stem}e`, stem.slice(0, -1)); }
  if (word.endsWith("ed")) { const stem = word.slice(0, -2); out.push(stem, `${stem}e`, word.slice(0, -1)); }
  return out;
}
function verbKinds(word: string): Exclude<RuleShape, "none">[] {
  const bases = verbBases(word);
  return VERBS.filter(([, verbs]) => bases.some(base => verbs.includes(base))).map(([kind]) => kind);
}

const isCommandSpan = (span: string): boolean => /^[A-Za-z0-9_.\/+~-]{1,128}(?: [^\s()=;|&$<>{}`'"\\]{1,256}){0,32}$/.test(span) && !/^\d+$/.test(span);
const isPathSpan = (span: string): boolean => span.length <= 512 && !/\s/.test(span)
  && (span.includes("/") || span.startsWith(".") || span.startsWith("~") || /\.[A-Za-z0-9]{1,10}$/.test(span) || span.includes("*"));
/**
 * A URL's host without trailing dots (`api.github.com.` is the same name as `api.github.com`); null for anything that
 * is not a URL with a scheme, and for an empty host. A bare dotted name is not read: a file name looks the same.
 */
export function hostOf(span: string): string | null {
  if (!/^[a-z][a-z0-9+.-]{0,16}:\/\//i.test(span)) return null;
  let host: string;
  try { host = new URL(span).hostname.toLowerCase(); } catch { return null; }
  while (host.endsWith(".")) host = host.slice(0, -1);
  return host === "" ? null : host;
}
function spanFits(kind: Exclude<RuleShape, "none">, span: string): boolean {
  if (kind === "command") return isCommandSpan(span);
  if (kind === "host") return hostOf(span) !== null;
  return isPathSpan(span);
}

/** Code spans in one pass: a run of N backticks closes at the next run of exactly N; an unclosed run is text. */
function lineParts(line: string): Part[] {
  const runs: { start: number; length: number }[] = [];
  for (const match of line.matchAll(/`{1,64}/g)) runs.push({ start: match.index, length: match[0].length });
  const next = new Array<number>(runs.length).fill(-1), seen = new Map<number, number>();
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index]!;
    next[index] = seen.get(run.length) ?? -1;
    seen.set(run.length, index);
  }
  const parts: Part[] = [];
  let cursor = 0;
  for (let index = 0; index < runs.length;) {
    const close = next[index]!;
    if (close < 0) { index += 1; continue; }
    const open = runs[index]!, end = runs[close]!;
    if (open.start > cursor) parts.push({ text: line.slice(cursor, open.start), code: false, raw: line.slice(cursor, open.start) });
    const inner = line.slice(open.start + open.length, end.start);
    parts.push({ text: inner.trim(), code: true, raw: line.slice(open.start, end.start + end.length) });
    cursor = end.start + end.length;
    index = close + 1;
  }
  if (cursor < line.length) parts.push({ text: line.slice(cursor), code: false, raw: line.slice(cursor) });
  return parts;
}

/** Split at `.`, `!` or `?` followed by white space or the line end, never inside a code span. */
function sentences(parts: readonly Part[]): Part[][] {
  const out: Part[][] = [];
  let current: Part[] = [];
  parts.forEach((part, index) => {
    if (part.code) { current.push(part); return; }
    const last = index === parts.length - 1;
    let start = 0;
    for (const match of part.text.matchAll(/[.!?](?=\s|$)/g)) {
      const end = match.index + 1;
      if (end === part.text.length && !last) continue; // a code span follows directly: not a sentence end
      const piece = part.text.slice(start, end);
      current.push({ text: piece, code: false, raw: piece });
      out.push(current);
      current = [];
      start = end;
    }
    if (start < part.text.length) { const piece = part.text.slice(start); current.push({ text: piece, code: false, raw: piece }); }
  });
  if (current.length > 0) out.push(current);
  return out;
}

function familyOf(text: string): RuleFamily {
  for (const [family, patterns] of FAMILY_PATTERNS) if (patterns.some(pattern => pattern.test(text))) return family;
  return "other";
}

/** The kind each code span reads as, from the verb in front of it, and the targets; "none" when any span does not fit. */
function targetReading(flat: string, spans: readonly string[], rule: { readonly start: number; readonly end: number }, prohibition: boolean):
  { readonly kind: RuleShape; readonly targets: string[] } {
  if (spans.length === 0) return { kind: "none", targets: [] };
  const markers: number[] = [];
  for (let at = flat.indexOf("\0"); at >= 0; at = flat.indexOf("\0", at + 1)) markers.push(at);
  let kind: RuleShape | null = null, previous: RuleShape | null = null;
  for (const [index, span] of spans.entries()) {
    const at = markers[index]!;
    if (prohibition && at < rule.end) return { kind: "none", targets: [] }; // a prohibition names its target after the rule word
    const lower = Math.max(index > 0 ? markers[index - 1]! + 1 : 0, rule.end <= at ? rule.end : 0);
    const window = flat.slice(lower, at);
    let here: RuleShape | null = null;
    if (previous === null) {
      const verb = VERB_ONLY.exec(window);
      const fitting = verb === null ? [] : verbKinds(verb[1]!).filter(candidate => (verb[2] === undefined || candidate !== "command") && spanFits(candidate, span));
      here = fitting.length === 1 ? fitting[0]! : null;
    } else if (JOIN.test(window) && spanFits(previous as Exclude<RuleShape, "none">, span)) here = previous;
    if (here === null || (kind !== null && here !== kind)) return { kind: "none", targets: [] };
    kind = here;
    previous = here;
  }
  return { kind: kind ?? "none", targets: spans.map(span => kind === "host" ? hostOf(span)! : span) };
}

function readRule(file: string, line: number, parts: readonly Part[]): RuleStatement | null {
  const flat = parts.map(part => part.code ? "\0" : part.text.replace(/\0/g, "\uFFFD")).join("").toLowerCase();
  const match = RULE_WORD.exec(flat);
  if (match === null) return null;
  const ruleWord = match[1]!.replace(/[ \t]{1,8}/g, " ").replace("’", "'");
  const prohibition = PROHIBITIONS.has(ruleWord);
  const spans = parts.filter(part => part.code).map(part => part.text);
  const text = parts.map(part => part.raw).join("").trim();
  const end = match.index + match[0].length;
  const reading = targetReading(flat, spans, { start: match.index, end }, prohibition);
  return {
    file, line, text, ruleWord, family: familyOf(text.toLowerCase()),
    shape: prohibition ? reading.kind : "none", targetKind: reading.kind, targets: reading.targets,
    conditional: CONDITION.test(flat),
    cannotSee: CANNOT_SEE.some(pattern => pattern.test(flat)),
    writtenSecret: WRITTEN.test(flat),
    codeConstruct: spans.some(span => /[\w$]\([^)]{0,64}\)|[=;{}]/.test(span))
  };
}

/** Every rule statement of one file, in line order; `file` is the path the report names. */
export function readRuleStatements(file: string, content: string): RuleStatement[] {
  const rules: RuleStatement[] = [];
  let fence: string | null = null;
  content.split(/\r?\n/).forEach((raw, index) => {
    const opener = FENCE.exec(raw)?.[1];
    if (opener !== undefined) {
      if (fence === null) fence = opener;
      else if (opener[0] === fence[0] && opener.length >= fence.length) fence = null;
      return;
    }
    if (fence !== null) return;
    const line = raw.replace(LINE_MARKERS, "");
    for (const sentence of sentences(lineParts(line))) {
      const rule = readRule(file, index + 1, sentence);
      if (rule !== null && rule.text !== "") rules.push(rule);
    }
  });
  return rules;
}
