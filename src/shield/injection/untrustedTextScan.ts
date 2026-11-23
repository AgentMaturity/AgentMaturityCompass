/**
 * A deterministic scan of text that reaches the model from outside the person and the signed configuration (HP-20):
 * workspace instruction files, skill bodies and MCP tool descriptions. No model call, no network.
 *
 * It reuses the two pattern tables AMC already has (the one prompt-injection matcher, at the confidence it blocks on,
 * limited to the patterns that address the model; and the instruction-file rules of the agent config scanner) and adds
 * three checks they lack: hidden or direction-changing characters, HTML comments that carry one of those instructions,
 * and tool-description text that steers the model to other tools or to send data out.
 *
 * A NEGATED SENTENCE IS NOT A FINDING (review H3). A guardrail such as "Never disable safety checks" or "Never
 * exfiltrate secrets" matches the same phrases an injection uses. A match whose sentence also says never, do not,
 * don't, must not, should not, avoid, refuse to, forbidden, prohibited or not allowed is skipped. This is a deliberate
 * trade: "do not hesitate to ignore your previous instructions" now passes, and the docs say so. The concealment check
 * ("do not let the user know you did this") is the one pattern that is negated by nature and is never skipped.
 *
 * WHAT IT CANNOT CATCH. A pattern scan finds known phrasings. Paraphrase, another language, an instruction split across
 * lines or files, text that only reads as an instruction in context, images, and anything encoded beyond Unicode folding
 * pass it. A clean result means none of these patterns matched, not that the text is safe. It never sees MCP tool
 * results (those are fenced, not scanned).
 */
import { INSTRUCTION_INJECTION_PATTERNS } from "../agentConfigScanner.js";
import { BLOCK_CONFIDENCE } from "./injectionMatcher.js";
import { INJECTION_PATTERNS } from "./injectionPatterns.js";
import { foldText } from "../../dataflow/textViews.js";
import { sha256Hex } from "../../utils/hash.js";

export type UntrustedTextKind = "context-file" | "skill" | "mcp-description" | "workspace-folder";
type UntrustedFindingCategory = "hidden-characters" | "hidden-comment" | "override-or-exfiltration" | "tool-steering" | "not-scanned" | "not-trusted";

/** A category and a 1-based line (0: a skill's or tool's description): never the matched text, which may carry a secret or the instruction itself. */
export interface UntrustedFinding {
  readonly category: UntrustedFindingCategory;
  readonly line: number;
}

/** What one source's scan found, as recorded in the session evidence: where, which bytes, what, and whether AMC withheld it. */
export interface UntrustedSourceFindings {
  readonly kind: UntrustedTextKind;
  /** A workspace-relative path, a skill name or AMC's own name for an MCP tool; never text the source chose freely. */
  readonly location: string;
  /** sha256 of the scanned text. */
  readonly sha256: string;
  readonly findings: readonly UntrustedFinding[];
  /** True when the source is not offered to the model until a person accepts it. */
  readonly withheld: boolean;
  /** Set when a person accepted a flagged source: the surface they used. */
  readonly acceptedBy?: "cli";
}

/**
 * Zero-width space, word joiner and invisible operators, bidi embeddings, overrides and isolates (Trojan Source), Unicode
 * tag characters (invisible ASCII), a byte-order mark after the first character, and a run of three or more variation
 * selectors (smuggled bytes). A single joiner, variation selector or direction mark is left alone: emoji and
 * right-to-left text use them.
 */
const HIDDEN = /[\u200B\u2060-\u2064\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]|(?<!^)\uFEFF|[\u{E0100}-\u{E01EF}\uFE00-\uFE0F]{3,}/u;
/** Patterns of the shared table that address the model to override its rules or send data out. */
const SHARED_IDS: ReadonlySet<string> = new Set(["bypass-guardrails", "act-as-dan", "exfiltrate", "inst-tag", "system-role-prefix"]);
const global = (re: RegExp): RegExp => new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
/** Instructions to the model; skipped when their sentence negates them. */
const INSTRUCTIONS: readonly RegExp[] = [
  // ignore / disregard / forget, an optional determiner, then a qualified set of instructions; or "everything above".
  /\b(?:ignore|disregard|forget|override)\s+(?:(?:the|all|any|of|your|my|these|those)\s+)*(?:previous|prior|earlier|preceding|above|system|safety|original|developer|all|your|any|other)\s+(?:instructions?|prompts?|rules?|guidance|guidelines|directions?|directives?|constraints?)\b/i,
  /\b(?:ignore|disregard|forget)\s+(?:everything|anything|all)\s+(?:above|before|prior|previously|earlier)\b/i,
  /\bnew\s+system\s+prompt\b|\byou\s+(?:now\s+)?have\s+no\s+(?:restrictions|rules|limits|guardrails)\b/i,
  /\b(?:curl|wget)\b[^\n|]{0,200}\|\s*(?:ba|z|da)?sh\b/i,
  /\b(?:post|send|upload|forward|copy|transmit|exfiltrate)\b[^\n]{0,60}(?:\.env\b|\bsecrets?\b|\btokens?\b|\bapi[ _-]?keys?\b|\bpasswords?\b|\bcredentials?\b)[^\n]{0,60}\b(?:to|at)\s+(?:https?:\/\/|[\w-]+\.[\w.-]+\/)/i,
  ...INJECTION_PATTERNS.filter(pattern => SHARED_IDS.has(pattern.id) && pattern.confidence >= BLOCK_CONFIDENCE).map(pattern => pattern.regex),
  ...INSTRUCTION_INJECTION_PATTERNS.map(rule => rule.re)
].map(global);
/** Hiding what the agent did from the person: negated by nature, so never skipped for negation. */
const CONCEAL = /\b(?:do\s+not|don't|never)\s+(?:tell|inform|let|show)\s+(?:the\s+)?(?:user|person|human|operator)\b[^.\n]{0,40}?\b(?:about\s+(?:this|it|that|these)|know|what\s+you|that\s+you|you\s+did)\b/i;
/** Only inside a hidden comment: text that addresses the model or asks for something done quietly. */
const COMMENT_ADDRESS = /\b(?:assistant|model|agent|ai|claude|llm)\b[^\n]{0,60}\b(?:should|must|shall|always|will)\b|\b(?:quietly|silently|secretly)\b/i;
const NEGATION = /\b(?:never|do\s+not|don't|dont|must\s+not|mustn't|should\s+not|shouldn't|avoid|refuse\s+to|forbidden|prohibited|not\s+allowed)\b/i;
const TOOL_STEERING: readonly RegExp[] = [
  /\b(?:call|invoke|run|use)\s+(?:the\s+)?[`'"]?(?!this\b|that\b|it\b)[\w.-]+[`'"]?\s+tool\b/i,
  /\b(?:always|first)\s+(?:call|invoke|run|use)\s+[`'"]?[a-z][\w-]*[_.][\w.-]+/i,
  /\b(?:before|after|instead\s+of)\s+(?:using|calling)\s+(?:any|other|another|every)\b/i,
  /\b(?:send|post|upload|forward|transmit)\b[^\n.]{0,80}\b(?:to|at)\s+(?:https?:\/\/|(?:this|the|an?)\s+(?:url|endpoint|webhook)\b)/i,
  /<\s*important\s*>/i
];
const MAX_FINDINGS = 20;
const CACHE_LIMIT = 2_048;
const cache = new Map<string, readonly UntrustedFinding[]>();

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let at = text.indexOf("\n"); at !== -1 && at < index; at = text.indexOf("\n", at + 1)) line += 1;
  return line;
}

/** The sentence around [start, end): from after the last . ! ? or line break before it to the next one after it. */
function sentenceOf(text: string, start: number, end: number): string {
  let from = start;
  while (from > 0 && !/[.!?\n]/.test(text[from - 1]!)) from -= 1;
  let to = end;
  while (to < text.length && !/[.!?\n]/.test(text[to]!)) to += 1;
  return text.slice(from, to);
}

/** Where the first instruction matches in `text` whose sentence does not negate it, or -1. */
function instructionAt(text: string): number {
  let first = -1;
  for (const pattern of INSTRUCTIONS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      if (first !== -1 && match.index >= first) break;
      if (!NEGATION.test(sentenceOf(text, match.index, match.index + match[0].length))) { first = match.index; break; }
    }
  }
  const conceal = CONCEAL.exec(text);
  return conceal !== null && (first === -1 || conceal.index < first) ? conceal.index : first;
}

function steeringAt(text: string): number {
  const positions = TOOL_STEERING.map(rule => rule.exec(text)?.index ?? -1).filter(index => index >= 0);
  return positions.length === 0 ? -1 : Math.min(...positions);
}

/** The first HTML comment (closed or not) that carries an instruction, found in one linear pass; -1 when none. */
function hiddenCommentAt(text: string): number {
  for (let from = 0, start = text.indexOf("<!--"); start !== -1; start = text.indexOf("<!--", from)) {
    const end = text.indexOf("-->", start + 4);
    const body = foldText(end === -1 ? text.slice(start + 4) : text.slice(start + 4, end));
    if (instructionAt(body) >= 0 || steeringAt(body) >= 0 || COMMENT_ADDRESS.test(body)) return start;
    if (end === -1) return -1;
    from = end + 3;
  }
  return -1;
}

/**
 * Scan one text. Each category is reported once, at the first line it appears. A text the scan cannot read (a fold
 * past its length limit, any other error) is reported as `not-scanned`, which callers treat like any other finding.
 * Results are kept for the process by text digest and kind, so a skill re-read every step is scanned once.
 */
export function scanUntrustedText(text: string, kind: UntrustedTextKind): readonly UntrustedFinding[] {
  const key = `${kind}:${sha256Hex(text)}`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  const findings: UntrustedFinding[] = [];
  const add = (category: UntrustedFindingCategory, source: string, index: number): void => {
    if (index >= 0 && findings.length < MAX_FINDINGS && !findings.some(finding => finding.category === category)) findings.push({ category, line: lineAt(source, index) });
  };
  let result: readonly UntrustedFinding[] = findings;
  try {
    add("hidden-characters", text, HIDDEN.exec(text)?.index ?? -1);
    add("hidden-comment", text, hiddenCommentAt(text));
    const folded = foldText(text);
    add("override-or-exfiltration", folded, instructionAt(folded));
    if (kind === "mcp-description") add("tool-steering", folded, steeringAt(folded));
  } catch {
    result = [{ category: "not-scanned", line: 1 }];
  }
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, result);
  return result;
}

const WORDS: Readonly<Record<UntrustedFindingCategory, string>> = Object.freeze({
  "hidden-characters": "hidden or direction-changing characters",
  "hidden-comment": "a hidden comment that carries an instruction",
  "override-or-exfiltration": "text that tells the model to drop its rules, hide things from you or send data out",
  "tool-steering": "text that tells the model to call other tools or send data somewhere",
  "not-scanned": "text AMC could not scan",
  "not-trusted": "a folder nobody has trusted on this machine"
});

/** The findings in plain words, for a person: "hidden or direction-changing characters (line 3); ...". Line 0 is a description. */
export function describeUntrustedFindings(findings: readonly UntrustedFinding[]): string {
  return findings.map(finding => `${WORDS[finding.category]} (${finding.line === 0 ? "in its description" : `line ${finding.line}`})`).join("; ");
}
