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
  return tokenize(command, false);
}

/** Words for deny checks on literal home/glob spellings. These are never an executable or approvable plan. */
export function unexpandedDenySegments(command: string): readonly ShellCommandSegment[] {
  return tokenize(command, true).segments;
}

function tokenize(command: string, keepTargetSpelling: boolean): ShellCommandPlan {
  if (Buffer.byteLength(command, "utf8") > MAX_COMMAND_BYTES) {
    return invalidPlan("COMMAND_TOO_LONG");
  }
  // HP-16: a carriage return is an ordinary character to the shell, also before a new line and after a backslash, so
  // any reading of it here could disagree with what runs; NUL cannot reach a process at all. The command is refused,
  // never rewritten: the bytes judged are the bytes run.
  const control = ["\r", "\0"].find(char => command.includes(char));
  if (control !== undefined) return invalidPlan("COMMAND_SYNTAX_UNSUPPORTED", unreadCharacter(control));
  if (!command.trim()) return invalidPlan("COMMAND_EMPTY");

  return new ShellTokenizer().read(command, keepTargetSpelling);
}

function unsupported(char: string): ShellCommandPlan {
  return invalidPlan("COMMAND_SYNTAX_UNSUPPORTED", unreadCharacter(char));
}

/** Scanner state for one invocation. The original words and the deny rule's quoted spellings stay paired. */
class ShellTokenizer {
  private readonly segments: ShellCommandSegment[] = [];
  private connector: ShellCommandConnector = null;
  private tokens: string[] = [];
  private judged: string[] = [];
  private token = "";
  private raw = "";
  private quotedSpecial = false;
  private tokenStarted = false;
  private quote: "'" | '"' | null = null;

  // A quoted space or operator keeps its spelling for deny matching. Other words use their dequoted value.
  private finishToken(): ShellCommandPlanReasonCode | null {
    if (!this.tokenStarted) return null;
    this.tokens.push(this.token);
    this.judged.push(this.quotedSpecial ? this.raw : this.token);
    this.token = "";
    this.raw = "";
    this.quotedSpecial = false;
    this.tokenStarted = false;
    return this.tokens.length > MAX_TOKENS_PER_SEGMENT ? "COMMAND_TOKEN_LIMIT_EXCEEDED" : null;
  }

  private finishSegment(next: ShellCommandConnector): ShellCommandPlanReasonCode | null {
    const tokenError = this.finishToken();
    if (tokenError) return tokenError;
    const [binary, ...argv] = this.tokens;
    if (!binary) return "COMMAND_EMPTY_SEGMENT";
    const segment = { index: this.segments.length, connector: this.connector, binary, argv };
    judgedWords.set(segment, this.judged);
    this.segments.push(segment);
    this.tokens = [];
    this.judged = [];
    this.connector = next;
    return this.segments.length > MAX_SEGMENTS ? "COMMAND_SEGMENT_LIMIT_EXCEEDED" : null;
  }

  private readQuoted(char: string): ShellCommandPlan | null {
    this.raw += char;
    if (char === this.quote) {
      this.quote = null;
    } else {
      if (this.quote === '"' && expansionUnsupported(char)) return unsupported(char);
      this.token += char;
      if (QUOTED_SPECIAL.test(char)) this.quotedSpecial = true;
    }
    return null;
  }

  read(command: string, keepTargetSpelling: boolean): ShellCommandPlan {
    for (let index = 0; index < command.length; index += 1) {
      const char = command[index]!;
      // Backslashes outside single quotes can change the shell's reading, including inside double quotes.
      if (char === "\\" && this.quote !== "'") {
        return command[index + 1] === undefined ? invalidPlan("COMMAND_UNTERMINATED_ESCAPE", unreadCharacter(char)) : unsupported(char);
      }
      if (this.quote !== null) {
        const error = this.readQuoted(char);
        if (error) return error;
        continue;
      }
      if (char === "'" || char === '"') {
        this.quote = char;
        this.raw += char;
        this.tokenStarted = true;
        continue;
      }
      // A # starts a comment only at a word boundary.
      if (char === "#" && !this.tokenStarted) return unsupported(char);
      const denyTarget = keepTargetSpelling && (char === "~" || char === "*");
      if ((!denyTarget && syntaxUnsupported(char)) || (char === "&" && command[index + 1] !== "&")) return unsupported(char);

      const next = connectorAt(command, index);
      if (next) {
        const error = this.finishSegment(next.connector);
        if (error) return invalidPlan(error);
        index += next.width - 1;
      } else if (char === " " || char === "\t") {
        const error = this.finishToken();
        if (error) return invalidPlan(error);
      } else {
        // Only a plain space and a tab split shell words. Other whitespace could give a different plan.
        if (/\s/u.test(char)) return unsupported(char);
        this.token += char;
        this.raw += char;
        this.tokenStarted = true;
      }
    }
    return this.finish();
  }

  private finish(): ShellCommandPlan {
    if (this.quote !== null) return invalidPlan("COMMAND_UNTERMINATED_QUOTE");
    if (!this.tokens.length && !this.tokenStarted && this.segments.length) return invalidPlan("COMMAND_TRAILING_SEPARATOR");
    const error = this.finishSegment(null);
    if (error) return invalidPlan(error);
    return {
      schemaVersion: SHELL_COMMAND_PLAN_SCHEMA_VERSION,
      status: "parsed",
      compound: this.segments.length > 1,
      segments: this.segments,
      reasonCodes: [],
    };
  }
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
