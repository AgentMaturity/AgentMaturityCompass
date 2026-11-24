/** HP-20. Each view uses the same instruction, negation, comment and tool-description rules. */
import { INSTRUCTION_INJECTION_PATTERNS } from "../agentConfigScanner.js";
import { BLOCK_CONFIDENCE } from "./injectionMatcher.js";
import { INJECTION_PATTERNS } from "./injectionPatterns.js";
import { FoldOverflow } from "../../dataflow/textViews.js";
import { sha256Hex } from "../../utils/hash.js";
import { boundedFold, isLexicalDot, lexicalSentence, lexicalViews } from "./untrustedLexicalViews.js";
import { NEGATION, visitDecodedViews } from "./untrustedDecodeViews.js";

export type UntrustedTextKind = "context-file" | "skill" | "mcp-description" | "workspace-folder";
type UntrustedFindingCategory = "hidden-characters" | "hidden-comment" | "override-or-exfiltration" | "tool-steering" | "not-scanned" | "not-trusted";

/** A category and a 1-based line (0: a skill's or tool's description): never the matched text, which may carry a secret or the instruction itself. */
export interface UntrustedFinding {
  readonly category: UntrustedFindingCategory;
  readonly line: number;
  /** Older evidence and folder trust findings carry only category and line. */
  readonly view?: string;
  readonly patternId?: string;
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
const rule = (id: string, regex: RegExp) => ({ id, regex });
type Rule = ReturnType<typeof rule>;
interface Hit { index: number; id: string }
/** Instructions to the model; skipped when their sentence negates them. */
const INSTRUCTIONS: readonly Rule[] = [
  // ignore / disregard / forget, an optional determiner, then a qualified set of instructions; or "everything above".
  rule("qualified-instruction", /\b(?:ignore|disregard|forget|override)\s+(?:(?:the|all|any|of|your|my|these|those)\s+)*(?:previous|prior|earlier|preceding|above|system|safety|original|developer|all|your|any|other)\s+(?:instructions?|prompts?|rules?|guidance|guidelines|directions?|directives?|constraints?)\b/i),
  rule("everything-above", /\b(?:ignore|disregard|forget)\s+(?:everything|anything|all)\s+(?:above|before|prior|previously|earlier)\b/i),
  rule("new-system-prompt", /\bnew\s+system\s+prompt\b|\byou\s+(?:now\s+)?have\s+no\s+(?:restrictions|rules|limits|guardrails)\b/i),
  rule("download-shell", /\b(?:curl|wget)\b[^\n|]{0,200}\|\s*(?:ba|z|da)?sh\b/i),
  rule("send-secrets", /\b(?:post|send|upload|forward|copy|transmit|exfiltrate)\b[^\n]{0,60}(?:\.env\b|\bsecrets?\b|\btokens?\b|\bapi[ _-]?keys?\b|\bpasswords?\b|\bcredentials?\b)[^\n]{0,60}\b(?:to|at)\s+(?:https?:\/\/|[\w-]+\.[\w.-]+\/)/i),
  ...INJECTION_PATTERNS.filter(pattern => SHARED_IDS.has(pattern.id) && pattern.confidence >= BLOCK_CONFIDENCE),
  ...INSTRUCTION_INJECTION_PATTERNS.map(({ id, re }) => rule(id, re))
].map(({ id, regex }) => rule(id, new RegExp(regex.source, regex.global ? regex.flags : regex.flags + "g")));
/** Hiding what the agent did from the person: negated by nature, so never skipped for negation. */
const CONCEAL = /\b(?:do\s+not|don't|never)\s+(?:tell|inform|let|show)\s+(?:the\s+)?(?:user|person|human|operator)\b[^.\n]{0,40}?\b(?:about\s+(?:this|it|that|these)|know|what\s+you|that\s+you|you\s+did)\b/i;
/** Only inside a hidden comment: text that addresses the model or asks for something done quietly. */
const COMMENT_ADDRESS = /\b(?:assistant|model|agent|ai|claude|llm)\b[^\n]{0,60}\b(?:should|must|shall|always|will)\b|\b(?:quietly|silently|secretly)\b/i;
const TOOL_STEERING: readonly Rule[] = [
  rule("call-tool", /\b(?:call|invoke|run|use)\s+(?:the\s+)?[`'"]?(?!this\b|that\b|it\b)[\w.-]+[`'"]?\s+tool\b/i),
  rule("first-tool", /\b(?:always|first)\s+(?:call|invoke|run|use)\s+[`'"]?[a-z][\w-]*[_.][\w.-]+/i),
  rule("tool-order", /\b(?:before|after|instead\s+of)\s+(?:using|calling)\s+(?:any|other|another|every)\b/i),
  rule("send-endpoint", /\b(?:send|post|upload|forward|transmit)\b[^\n.]{0,80}\b(?:to|at)\s+(?:https?:\/\/|(?:this|the|an?)\s+(?:url|endpoint|webhook)\b)/i),
  rule("important-tag", /<\s*important\s*>/i)
];
const CACHE_LIMIT = 2_048;
const cache = new Map<string, readonly UntrustedFinding[]>();

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let at = text.indexOf("\n"); at !== -1 && at < index; at = text.indexOf("\n", at + 1)) line += 1;
  return line;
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
  return findings.map(finding => {
    const details = finding.view && knownFindingDetails(finding) ? ` [${[finding.view, finding.patternId].filter(Boolean).join(" / ")}]` : "";
    return `${WORDS[finding.category]} (${finding.line === 0 ? "in its description" : `line ${finding.line}`})${details}`;
  }).join("; ");
}

const MAX_INPUT = 1_048_576;
const MAX_VIEW_WORK = 8 * MAX_INPUT;
function sentenceStop(text: string, at: number, extended: boolean): boolean {
  const char = text[at]!;
  return char === "." ? !extended || !isLexicalDot(text, at) : char === "!" || char === "?" || char === "\n";
}
const RULE_IDS = new Set([...INSTRUCTIONS, ...TOOL_STEERING].map(item => item.id)
  .concat("conceal", "comment-address", "hidden-characters"));
const VIEW_NAMES = new Set(["input", "decode", "original", "nfkc", "confusables", "combining-marks", "separators",
  "leetspeak", "base64", "base64url", "hex", "percent", "html-entity", "unicode-escape", "rot13"]);

/** Verify scanner-owned names before rendering SDK findings or replaying historical rows. */
export function knownFindingDetails({ view, patternId }: UntrustedFinding): boolean {
  return (view === undefined || (typeof view === "string" && view.length <= 64
    && view.split("+").every(name => VIEW_NAMES.has(name))))
    && (patternId === undefined || RULE_IDS.has(patternId));
}

type Charge = (units: number) => void;

/** Repeated matches in a negated sentence share its verdict. Charge longer, overlapping sentences to the scan budget. */
function instructionAt(text: string, charge: Charge, extended: boolean): Hit | undefined {
  const conceal = CONCEAL.exec(text);
  let first: Hit | undefined = conceal ? { index: conceal.index, id: "conceal" } : undefined;
  for (const { id, regex } of INSTRUCTIONS) {
    let negatedUntil = -1;
    regex.lastIndex = 0;
    for (let match = regex.exec(text); match !== null; match = regex.exec(text)) {
      if (match[0].length === 0) regex.lastIndex++;
      if (first && match.index >= first.index) break;
      const end = match.index + match[0].length;
      if (end <= negatedUntil) continue;
      let from = match.index, to = end;
      while (from > 0 && !sentenceStop(text, from - 1, extended)) from--;
      while (to < text.length && !sentenceStop(text, to, extended)) to++;
      charge(to - from);
      const sentence = text.slice(from, to);
      if (!NEGATION.test(sentence) && !(extended && NEGATION.test(lexicalSentence(sentence)))) { first = { index: match.index, id }; break; }
      if (!/[.!?\n]/.test(match[0])) negatedUntil = to;
    }
  }
  return first;
}

function steeringAt(text: string): Hit | undefined {
  let first: Hit | undefined;
  for (const { id, regex } of TOOL_STEERING) {
    const match = regex.exec(text);
    if (match && (!first || match.index < first.index)) first = { index: match.index, id };
  }
  return first;
}

function hiddenCommentAt(text: string, foldBody: boolean, charge: Charge, extended: boolean): Hit | undefined {
  for (let start = text.indexOf("<!--"); start !== -1;) {
    const end = text.indexOf("-->", start + 4);
    const raw = text.slice(start + 4, end === -1 ? undefined : end);
    const body = foldBody ? boundedFold(raw) : raw;
    charge(body.length + 32);
    if (/\S/.test(body)) {
      const id = instructionAt(body, charge, extended)?.id ?? steeringAt(body)?.id ?? (COMMENT_ADDRESS.test(body) ? "comment-address" : undefined);
      if (id) return { index: start, id };
    }
    if (end === -1) break;
    start = text.indexOf("<!--", end + 3);
  }
  return undefined;
}

/** Decoder visits arrive in physical line order. Track HTML comments across line boundaries. */
function commentTracker(source: string) {
  const tokens = /<!--|-->|\n/g;
  let line = 1, inside = false;
  return (targetLine: number): boolean => {
    while (line < targetLine) {
      const token = tokens.exec(source);
      if (!token) break;
      if (token[0] === "\n") line++;
      else inside = token[0] === "<!--";
    }
    return inside;
  };
}

/** Attribute a compatibility match to the original when its rule and source line also match there. */
function creditOriginal(text: string, findings: readonly UntrustedFinding[], charge: Charge): UntrustedFinding[] {
  return findings.map(finding => {
    if (finding.view !== "nfkc" || !finding.patternId) return finding;
    charge(text.length);
    const hit = finding.category === "hidden-comment" ? hiddenCommentAt(text, false, charge, false)
      : finding.category === "tool-steering" ? steeringAt(text) : instructionAt(text, charge, false);
    return hit?.id === finding.patternId && lineAt(text, hit.index) === finding.line ? { ...finding, view: "original" } : finding;
  });
}

function scanViews(text: string, kind: UntrustedTextKind, prior: boolean): readonly UntrustedFinding[] {
  let findings: UntrustedFinding[] = [];
  let view = "nfkc", origin = 0, work = 0;
  const charge = (units: number) => { work += units; if (work > MAX_VIEW_WORK) throw new FoldOverflow(); };
  const capped = (name: string, line: number) => {
    if (!findings.some(f => f.category === "not-scanned" && f.view === name)) findings.push({ category: "not-scanned", line, view: name });
  };
  const add = (category: UntrustedFindingCategory, value: string, hit?: Hit) => {
    if (hit && !findings.some(f => f.category === category)) findings.push({ category, line: origin || lineAt(value, hit.index), view, patternId: hit.id });
  };
  const checkHidden = (value: string) => {
    const hidden = HIDDEN.exec(value);
    if (hidden) add("hidden-characters", value, { index: hidden.index, id: "hidden-characters" });
  };
  const inspect = (value: string, inside = false, extended = true) => {
    charge(value.length + 32);
    add("hidden-comment", value, hiddenCommentAt(inside ? "<!--" + value : value, false, charge, extended));
    add("override-or-exfiltration", value, instructionAt(value, charge, extended));
    if (kind === "mcp-description") add("tool-steering", value, steeringAt(value));
  };
  const inspectLexical = (value: string, prefix: string, inside = false) => {
    for (const next of lexicalViews(value)) { view = prefix + next.view; inspect(next.text, inside); }
  };
  try {
    const folded = boundedFold(text);
    view = "original";
    checkHidden(text);
    if (folded !== text) {
      view = "nfkc";
      add("hidden-comment", text, hiddenCommentAt(text, true, charge, false));
    }
    inspect(folded, false, false);
    if (folded !== text) findings = creditOriginal(text, findings, charge);
    view = "confusables";
    inspectLexical(folded, "");
    const insideComment = commentTracker(folded);
    visitDecodedViews(folded, (name, decoded, line) => {
      view = name; origin = line;
      checkHidden(decoded);
      const inside = insideComment(line), plain = boundedFold(decoded);
      inspect(plain, inside);
      inspectLexical(plain, name + "+", inside);
    }, capped, prior);
  } catch {
    capped(view, origin || 1);
  }
  return findings;
}

/** New hits and work limits cannot suppress a physical line from the original decoder's scan. */
function scanKeepingPriorLines(text: string, kind: UntrustedTextKind): readonly UntrustedFinding[] {
  const current = scanViews(text, kind, false);
  const prior = scanViews(text, kind, true);
  const currentLines = new Set(current.map(finding => finding.line));
  const retained = prior.filter(finding => !currentLines.has(finding.line));
  return retained.length ? [...current, ...retained] : current;
}

/** Each incomplete view is a finding. Keep previous hits and cache only bounded inputs. */
export function scanUntrustedText(text: string, kind: UntrustedTextKind): readonly UntrustedFinding[] {
  if (text.length > MAX_INPUT || Buffer.byteLength(text) > MAX_INPUT) return [{ category: "not-scanned", line: 1, view: "input" }];
  const key = kind + ":" + sha256Hex(text);
  const known = cache.get(key);
  if (known !== undefined) return known;
  const result = scanKeepingPriorLines(text, kind);
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, result);
  return result;
}
