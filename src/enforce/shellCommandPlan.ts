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

/** HP-16: the first thing that made a plan unreadable, in words; kept beside the plan so its shape stays as recorded. */
const unreadDetails = new WeakMap<ShellCommandPlan, string>();
/** HP-16: each word as a deny pattern judges it (see `finishToken`); kept beside the segment for the same reason. */
const judgedWords = new WeakMap<ShellCommandSegment, readonly string[]>();

function invalidPlan(reason: ShellCommandPlanReasonCode, detail?: string): ShellCommandPlan {
  const plan: ShellCommandPlan = {
    schemaVersion: SHELL_COMMAND_PLAN_SCHEMA_VERSION,
    status: "invalid",
    compound: false,
    segments: [],
    reasonCodes: [reason],
  };
  if (detail !== undefined) unreadDetails.set(plan, detail);
  return plan;
}

/** An unreadable plan for a reason found after reading (a program AMC does not read, an unreadable inner command). */
export function unreadablePlan(detail: string): ShellCommandPlan {
  return invalidPlan("COMMAND_SYNTAX_UNSUPPORTED", detail);
}

/** The words of a segment as deny patterns judge them: quotes removed only where they held no space or operator. */
export function segmentJudgedWords(segment: ShellCommandSegment): readonly string[] {
  return judgedWords.get(segment) ?? [segment.binary, ...segment.argv];
}

/** The character that stopped the reader, named in words a person can act on. */
function unreadCharacter(char: string): string {
  switch (char) {
    case "$": return 'it uses "$" (a variable or a substitution)';
    case "`": return "it uses a backquote (a substitution)";
    case "<": case ">": return `it uses "${char}" (a redirect)`;
    case "(": case ")": return `it uses "${char}" (a subshell or group)`;
    case "{": case "}": return `it uses "${char}" (a group or a brace expansion)`;
    case "*": case "?": case "[": case "]": return `it uses "${char}" (a wildcard)`;
    case "~": return 'it uses "~" (the home folder)';
    case "&": return 'it uses a single "&" (runs a command in the background)';
    case "\\": return "it uses a backslash";
    case "#": return 'a word starts with "#" (the shell would treat the rest of the line as a comment)';
    case "\r": return "it uses a carriage return";
    case "\0": return "it uses a NUL character";
    default: return "it uses a space character other than a plain space or tab";
  }
}

const QUOTED_SPECIAL = /[\s;|&<>()]/u;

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
  const control = ["\r", "\0"].find(char => command.includes(char));
  if (control !== undefined) return invalidPlan("COMMAND_SYNTAX_UNSUPPORTED", unreadCharacter(control));
  if (!command.trim()) return invalidPlan("COMMAND_EMPTY");

  const segments: ShellCommandSegment[] = [];
  let connector: ShellCommandConnector = null;
  let tokens: string[] = [];
  let judged: string[] = [];
  let token = "";
  let raw = "";
  let quotedSpecial = false;
  let tokenStarted = false;
  let quote: "'" | "\"" | null = null;
  const unsupported = (char: string): ShellCommandPlan => invalidPlan("COMMAND_SYNTAX_UNSUPPORTED", unreadCharacter(char));

  // A word whose quoted part holds a space or an operator is judged as written (`'rm -rf build'` is a message, not a
  // command); any other word is judged without its quotes (`r"m"` is `rm`).
  const finishToken = (): ShellCommandPlanReasonCode | null => {
    if (!tokenStarted) return null;
    tokens.push(token);
    judged.push(quotedSpecial ? raw : token);
    token = "";
    raw = "";
    quotedSpecial = false;
    tokenStarted = false;
    return tokens.length > MAX_TOKENS_PER_SEGMENT ? "COMMAND_TOKEN_LIMIT_EXCEEDED" : null;
  };

  const finishSegment = (): ShellCommandPlanReasonCode | null => {
    const tokenError = finishToken();
    if (tokenError) return tokenError;
    if (tokens.length === 0) return "COMMAND_EMPTY_SEGMENT";
    const [binary, ...argv] = tokens;
    if (!binary) return "COMMAND_EMPTY_SEGMENT";
    const segment: ShellCommandSegment = { index: segments.length, connector, binary, argv };
    judgedWords.set(segment, judged);
    segments.push(segment);
    tokens = [];
    judged = [];
    if (segments.length > MAX_SEGMENTS) return "COMMAND_SEGMENT_LIMIT_EXCEEDED";
    return null;
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";

    if (quote === "'") {
      raw += char;
      if (char === "'") quote = null;
      else {
        token += char;
        if (QUOTED_SPECIAL.test(char)) quotedSpecial = true;
      }
      tokenStarted = true;
      continue;
    }

    // HP-16: a backslash outside single quotes is refused everywhere: unquoted, inside double quotes and before a new
    // line. Each of those is read by the shell in a way a reader can get wrong (a continuation inside a comment, a
    // backslash the shell keeps inside double quotes), so AMC does not read any of them.
    if (char === "\\") {
      return command[index + 1] === undefined ? invalidPlan("COMMAND_UNTERMINATED_ESCAPE", unreadCharacter(char)) : unsupported(char);
    }

    if (quote === "\"") {
      raw += char;
      if (char === "\"") {
        quote = null;
        tokenStarted = true;
        continue;
      }
      if (expansionUnsupported(char)) return unsupported(char);
      token += char;
      if (QUOTED_SPECIAL.test(char)) quotedSpecial = true;
      tokenStarted = true;
      continue;
    }

    if (char === "'" || char === "\"") {
      quote = char;
      raw += char;
      tokenStarted = true;
      continue;
    }
    // An unquoted # that starts a word starts a comment to the shell, which hides the rest of the line from it but not
    // from a reader: refused, never parsed (HP-16). A # inside a word is an ordinary character to both.
    if (char === "#" && !tokenStarted) return unsupported(char);
    if (syntaxUnsupported(char) || (char === "&" && command[index + 1] !== "&")) return unsupported(char);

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
    if (/\s/u.test(char)) return unsupported(char);
    token += char;
    raw += char;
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

const UNREAD_REASONS: Record<ShellCommandPlanReasonCode, string> = {
  COMMAND_EMPTY: "it is empty",
  COMMAND_TOO_LONG: `it is longer than ${MAX_COMMAND_BYTES} bytes`,
  COMMAND_TRAILING_SEPARATOR: "it ends with ;, |, && or ||",
  COMMAND_EMPTY_SEGMENT: "it has an empty part between ;, |, && or ||",
  COMMAND_UNTERMINATED_QUOTE: "a quote is not closed",
  COMMAND_UNTERMINATED_ESCAPE: "it ends with a backslash",
  COMMAND_SYNTAX_UNSUPPORTED: "it uses shell syntax AMC does not read",
  COMMAND_SEGMENT_LIMIT_EXCEEDED: `it has more than ${MAX_SEGMENTS} commands`,
  COMMAND_TOKEN_LIMIT_EXCEEDED: `one command has more than ${MAX_TOKENS_PER_SEGMENT} words`,
};

/** Why AMC could not read a command: the first thing that stopped it, in words a person can act on. */
export function unreadCommandReason(plan: ShellCommandPlan): string {
  return unreadDetails.get(plan) ?? UNREAD_REASONS[plan.reasonCodes[0] ?? "COMMAND_SYNTAX_UNSUPPORTED"];
}
