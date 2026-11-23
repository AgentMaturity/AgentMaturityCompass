export const SHELL_COMMAND_PLAN_SCHEMA_VERSION = "2026-07-13" as const;

export type ShellCommandConnector = null | "and" | "or" | "pipe" | "sequence" | "newline";

export type ShellCommandPlanReasonCode =
  | "COMMAND_EMPTY"
  | "COMMAND_TOO_LONG"
  | "COMMAND_TRAILING_SEPARATOR"
  | "COMMAND_EMPTY_SEGMENT"
  | "COMMAND_UNTERMINATED_QUOTE"
  | "COMMAND_UNTERMINATED_ESCAPE"
  | "COMMAND_SYNTAX_UNSUPPORTED"
  | "COMMAND_SEGMENT_LIMIT_EXCEEDED"
  | "COMMAND_TOKEN_LIMIT_EXCEEDED";

export interface ShellCommandSegment {
  index: number;
  connector: ShellCommandConnector;
  binary: string;
  argv: string[];
}

export interface ShellCommandPlan {
  schemaVersion: typeof SHELL_COMMAND_PLAN_SCHEMA_VERSION;
  status: "parsed" | "invalid";
  compound: boolean;
  segments: ShellCommandSegment[];
  reasonCodes: ShellCommandPlanReasonCode[];
}

const MAX_COMMAND_BYTES = 8_192;
const MAX_SEGMENTS = 32;
const MAX_TOKENS_PER_SEGMENT = 128;

function invalidPlan(reason: ShellCommandPlanReasonCode): ShellCommandPlan {
  return {
    schemaVersion: SHELL_COMMAND_PLAN_SCHEMA_VERSION,
    status: "invalid",
    compound: false,
    segments: [],
    reasonCodes: [reason],
  };
}

function connectorAt(command: string, index: number): {
  connector: Exclude<ShellCommandConnector, null>;
  width: number;
} | null {
  const char = command[index];
  const next = command[index + 1];
  if (char === "&" && next === "&") return { connector: "and", width: 2 };
  if (char === "|" && next === "|") return { connector: "or", width: 2 };
  if (char === "|") return { connector: "pipe", width: 1 };
  if (char === ";") return { connector: "sequence", width: 1 };
  if (char === "\n") return { connector: "newline", width: 1 };
  return null;
}

function syntaxUnsupported(char: string): boolean {
  return char === "\0"
    || char === "`"
    || char === "$"
    || char === "<"
    || char === ">"
    || char === "("
    || char === ")"
    || char === "{"
    || char === "}"
    || char === "*"
    || char === "?"
    || char === "["
    || char === "]"
    || char === "~";
}

function expansionUnsupported(char: string): boolean {
  return char === "\0" || char === "`" || char === "$";
}

/**
 * Parses a deliberately bounded shell subset for policy review only.
 * It never expands variables, substitutions, redirections, or shell groups.
 */
export function parseShellCommandPlan(command: string): ShellCommandPlan {
  if (Buffer.byteLength(command, "utf8") > MAX_COMMAND_BYTES) {
    return invalidPlan("COMMAND_TOO_LONG");
  }
  // HP-16: a carriage return is an ordinary character to the shell, also before a new line and after a backslash, so
  // any reading of it here could disagree with what runs; NUL cannot reach a process at all. The command is refused,
  // never rewritten: the bytes judged are the bytes run.
  if (command.includes("\r") || command.includes("\0")) return invalidPlan("COMMAND_SYNTAX_UNSUPPORTED");
  if (!command.trim()) return invalidPlan("COMMAND_EMPTY");

  const segments: ShellCommandSegment[] = [];
  let connector: ShellCommandConnector = null;
  let tokens: string[] = [];
  let token = "";
  let tokenStarted = false;
  let quote: "'" | "\"" | null = null;

  const finishToken = (): ShellCommandPlanReasonCode | null => {
    if (!tokenStarted) return null;
    tokens.push(token);
    token = "";
    tokenStarted = false;
    return tokens.length > MAX_TOKENS_PER_SEGMENT ? "COMMAND_TOKEN_LIMIT_EXCEEDED" : null;
  };

  const finishSegment = (): ShellCommandPlanReasonCode | null => {
    const tokenError = finishToken();
    if (tokenError) return tokenError;
    if (tokens.length === 0) return "COMMAND_EMPTY_SEGMENT";
    const [binary, ...argv] = tokens;
    if (!binary) return "COMMAND_EMPTY_SEGMENT";
    segments.push({ index: segments.length, connector, binary, argv });
    tokens = [];
    if (segments.length > MAX_SEGMENTS) return "COMMAND_SEGMENT_LIMIT_EXCEEDED";
    return null;
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";

    if (quote === "'") {
      if (char === "'") quote = null;
      else token += char;
      tokenStarted = true;
      continue;
    }

    if (quote === "\"") {
      if (char === "\"") {
        quote = null;
        tokenStarted = true;
        continue;
      }
      if (char === "\\") {
        const next = command[index + 1];
        if (next === undefined) return invalidPlan("COMMAND_UNTERMINATED_ESCAPE");
        // Inside double quotes the shell drops a backslash only before $ ` " \ and a new line and keeps it before
        // anything else. Reading either way could disagree with the shell or with how this reader read it before, so
        // such a line is refused (HP-16).
        if (next !== "\n" && next !== "$" && next !== "`" && next !== "\"" && next !== "\\") return invalidPlan("COMMAND_SYNTAX_UNSUPPORTED");
        if (next !== "\n") token += next;
        tokenStarted = true;
        index += 1;
        continue;
      }
      if (expansionUnsupported(char)) return invalidPlan("COMMAND_SYNTAX_UNSUPPORTED");
      token += char;
      tokenStarted = true;
      continue;
    }

    if (char === "'" || char === "\"") {
      quote = char;
      tokenStarted = true;
      continue;
    }
    if (char === "\\") {
      const next = command[index + 1];
      if (next === undefined) return invalidPlan("COMMAND_UNTERMINATED_ESCAPE");
      if (next === "\n") {
        index += 1;
        continue;
      }
      token += next;
      tokenStarted = true;
      index += 1;
      continue;
    }
    if (syntaxUnsupported(char) || (char === "&" && command[index + 1] !== "&")) {
      return invalidPlan("COMMAND_SYNTAX_UNSUPPORTED");
    }

    const nextConnector = connectorAt(command, index);
    if (nextConnector) {
      const segmentError = finishSegment();
      if (segmentError) return invalidPlan(segmentError);
      connector = nextConnector.connector;
      index += nextConnector.width - 1;
      continue;
    }

    if (char === " " || char === "\t") {
      const tokenError = finishToken();
      if (tokenError) return invalidPlan(tokenError);
      continue;
    }
    // The shell splits words only at spaces and tabs; a vertical tab, form feed or Unicode space outside quotes is part
    // of a word to it, so this reader refuses rather than guess (HP-16).
    if (/\s/u.test(char)) return invalidPlan("COMMAND_SYNTAX_UNSUPPORTED");
    token += char;
    tokenStarted = true;
  }

  if (quote) return invalidPlan("COMMAND_UNTERMINATED_QUOTE");
  if (tokens.length === 0 && !tokenStarted && segments.length > 0) {
    return invalidPlan("COMMAND_TRAILING_SEPARATOR");
  }
  const segmentError = finishSegment();
  if (segmentError) return invalidPlan(segmentError);

  return {
    schemaVersion: SHELL_COMMAND_PLAN_SCHEMA_VERSION,
    status: "parsed",
    compound: segments.length > 1,
    segments,
    reasonCodes: [],
  };
}

/** `NAME=value` words the shell treats as assignments for one command, not as the command. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * HP-16: the texts a deny pattern is matched against for one simple command, after the tokenizer removed quotes and
 * escapes: the words as written, the program by its base name (`/bin/rm` is `rm`), and both without leading
 * assignments (`FOO=1 rm`). Each is one more chance for a deny pattern to hit; none can stop one that hits elsewhere.
 */
function segmentTexts(segment: ShellCommandSegment): string[] {
  const words = [segment.binary, ...segment.argv];
  const command = words.findIndex(word => !ASSIGNMENT.test(word));
  const variants = [words, command > 0 ? words.slice(command) : []].filter(list => list.length > 0);
  return variants.flatMap(list => [list.join(" "), [list[0]!.split("/").pop() || list[0]!, ...list.slice(1)].join(" ")]);
}

/** Whether a deny pattern hits one simple command the tokenizer read. */
export function denyPatternHitsSegment(pattern: RegExp, segment: ShellCommandSegment): boolean {
  return segmentTexts(segment).some(text => pattern.test(text));
}

/** Whether a deny pattern hits the command: its raw text, or any simple command the tokenizer read in it. */
export function denyPatternHits(pattern: RegExp, command: string, plan: ShellCommandPlan): boolean {
  return pattern.test(command) || plan.segments.some(segment => denyPatternHitsSegment(pattern, segment));
}

/**
 * The words of an allowed-command rule (`git status`), or null when the rule is not one plain simple command. A rule
 * covers a simple command whose first words are exactly these, so `git status` covers `git status --short` and never
 * `git push`, `/usr/bin/git status` or `FOO=1 git status`.
 */
export function commandRuleWords(rule: string): string[] | null {
  const plan = parseShellCommandPlan(rule);
  const only = plan.status === "parsed" && plan.segments.length === 1 ? plan.segments[0]! : null;
  return only === null ? null : [only.binary, ...only.argv];
}

/** Whether one simple command starts with the words of one of the rules. */
export function commandRulesCoverSegment(rules: readonly (readonly string[])[], segment: ShellCommandSegment): boolean {
  const words = [segment.binary, ...segment.argv];
  return rules.some(rule => rule.length > 0 && rule.length <= words.length && rule.every((word, index) => words[index] === word));
}

/** Whether every simple command in a parsed plan starts with the words of one of the rules. */
export function commandRulesCover(rules: readonly (readonly string[])[], plan: ShellCommandPlan): boolean {
  return plan.status === "parsed" && plan.segments.every(segment => commandRulesCoverSegment(rules, segment));
}

const UNREAD_REASONS: Record<ShellCommandPlanReasonCode, string> = {
  COMMAND_EMPTY: "it is empty",
  COMMAND_TOO_LONG: `it is longer than ${MAX_COMMAND_BYTES} bytes`,
  COMMAND_TRAILING_SEPARATOR: "it ends with ;, |, && or ||",
  COMMAND_EMPTY_SEGMENT: "it has an empty part between ;, |, && or ||",
  COMMAND_UNTERMINATED_QUOTE: "a quote is not closed",
  COMMAND_UNTERMINATED_ESCAPE: "it ends with a backslash",
  COMMAND_SYNTAX_UNSUPPORTED: "it uses $, a backquote, < or >, a wildcard (* ? [ ]), brackets ( ) { }, ~, a single &, a carriage return, a space character other than a plain space or tab, or a backslash inside double quotes before another character",
  COMMAND_SEGMENT_LIMIT_EXCEEDED: `it has more than ${MAX_SEGMENTS} commands`,
  COMMAND_TOKEN_LIMIT_EXCEEDED: `one command has more than ${MAX_TOKENS_PER_SEGMENT} words`,
};

/** Why AMC could not read a command, in words a person can act on. */
export function unreadCommandReason(plan: ShellCommandPlan): string {
  return UNREAD_REASONS[plan.reasonCodes[0] ?? "COMMAND_SYNTAX_UNSUPPORTED"];
}
