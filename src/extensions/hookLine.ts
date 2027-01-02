/**
 * Reads the line that a hook of Claude Code or Codex hands to a shell, far enough to say which programs it starts. It runs
 * nothing. A line that it cannot read to the end is null, and AMC does not take such a hook over.
 */
export interface LineWord {
  readonly start: number;
  readonly end: number;
  /** Without its quotes, and with the two folders filled in. Null when another variable or a command stands in it. */
  readonly value: string | null;
}
/** One program with its words, without what stands before it (`A=b`, `if`) and without files that it reads or writes. */
export type LineCommand = readonly LineWord[];

const BEFORE_A_COMMAND: ReadonlySet<string> = new Set(["if", "then", "elif", "else", "do", "while", "until", "!", "{", "}", "fi", "done", "time"]);
const VARIABLE = /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/y;
/** Signs that this reader does not follow: old command marks, texts below the line, arithmetic, choices. */
class Unread extends Error {}

export function commandsIn(line: string, folders: Readonly<Record<string, string>>): readonly LineCommand[] | null {
  const commands: LineWord[][] = [];
  /** Reads until `closing`, and answers where that stands. */
  const read = (from: number, closing: ")" | null): number => {
    let at = from, words: LineWord[] = [], aside = false;
    const ends = (): void => { if (words.length > 0) commands.push(words); words = []; aside = false; };
    const wordAt = (start: number): void => {
      let value: string | null = "", quoted = false;
      const add = (text: string): void => { if (value !== null) value += text; };
      const dollar = (): void => {
        if (line.startsWith("$((", at)) throw new Unread();
        if (line[at + 1] === "(") { at = read(at + 2, ")") + 1; value = null; return; }
        VARIABLE.lastIndex = at;
        const found = VARIABLE.exec(line), name = found?.[1] ?? found?.[2];
        if (found === null) {
          const next = line[at + 1] ?? "";
          if (next === "{" || next === "'") throw new Unread();
          if (/[0-9?@*#$!-]/.test(next)) { value = null; at += 2; } else { add("$"); at += 1; }
          return;
        }
        at = VARIABLE.lastIndex;
        if (name !== undefined && Object.hasOwn(folders, name)) add(folders[name]!); else value = null;
      };
      while (at < line.length && !/[\s;|&()<>]/.test(line[at]!)) {
        const sign = line[at]!;
        if (sign === "`") throw new Unread();
        if (sign === "\\") { if (line[at + 1] !== "\n") add(line[at + 1] ?? ""); quoted = true; at += 2; }
        else if (sign === "'") { const end = line.indexOf("'", at + 1); if (end < 0) throw new Unread(); add(line.slice(at + 1, end)); quoted = true; at = end + 1; }
        else if (sign === '"') {
          quoted = true;
          for (at += 1; line[at] !== '"';) {
            if (at >= line.length || line[at] === "`") throw new Unread();
            if (line[at] === "$") dollar();
            else if (line[at] === "\\") { add(/[$`"\\]/.test(line[at + 1] ?? "") ? line[at + 1]! : line.slice(at, at + 2)); at += 2; }
            else { add(line[at]!); at += 1; }
          }
          at += 1;
        } else if (sign === "$") dollar();
        else { add(at === start && sign === "~" && /[/\s]|^$/.test(line[at + 1] ?? "") ? folders.HOME ?? "~" : sign); at += 1; }
      }
      const word = { start, end: at, value }, raw = line.slice(start, at);
      if (aside) { aside = false; return; }
      if (words.length === 0) {
        if (!quoted && raw === "case") throw new Unread();
        if ((!quoted && BEFORE_A_COMMAND.has(raw)) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(raw)) return;
      }
      words.push(word);
    };
    while (at < line.length) {
      const sign = line[at]!;
      if (sign === ")" ) { if (closing === null) throw new Unread(); ends(); return at; }
      if (sign === "\n" || sign === ";" || sign === "|" || sign === "&") { if (sign === "&" && line[at + 1] === ">") { at += 1; continue; } ends(); at += 1; }
      else if (/\s/.test(sign)) at += 1;
      else if (sign === "(") { ends(); at = read(at + 1, ")") + 1; }
      else if (sign === "<" || sign === ">") {
        if (line.startsWith("<<", at) || line[at + 1] === "(") throw new Unread();
        at += line[at + 1] === ">" ? 2 : 1;
        if (line[at] === "&") { at += 1; while (/[0-9-]/.test(line[at] ?? "")) at += 1; } else aside = true;
      } else if (sign === "#") { const end = line.indexOf("\n", at); at = end < 0 ? line.length : end; }
      else wordAt(at);
    }
    if (closing !== null) throw new Unread();
    ends();
    return at;
  };
  try { read(0, null); return commands; } catch (error) { if (error instanceof Unread) return null; throw error; }
}
