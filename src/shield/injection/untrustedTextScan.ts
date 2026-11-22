/**
 * A deterministic scan of text that reaches the model from outside the person and the signed configuration (HP-20):
 * workspace instruction files, skill bodies and MCP tool descriptions. No model call, no network.
 *
 * It reuses the two pattern tables AMC already has (the one prompt-injection matcher, at the confidence it blocks on,
 * limited to the patterns that address the model; and the instruction-file rules of the agent config scanner) and adds
 * three checks they lack: hidden or direction-changing characters, HTML comments that carry one of those instructions,
 * and tool-description text that steers the model to other tools or to send data out.
 *
 * WHAT IT CANNOT CATCH. A pattern scan finds known phrasings. Paraphrase, another language, an instruction split across
 * lines or files, text that only reads as an instruction in context, images, and anything encoded beyond Unicode folding
 * pass it. A clean result means none of these patterns matched, not that the text is safe. It never sees MCP tool
 * results (those are fenced, not scanned).
 */
import { INSTRUCTION_INJECTION_PATTERNS } from "../agentConfigScanner.js";
import { BLOCK_CONFIDENCE, matchInjection } from "./injectionMatcher.js";
import { foldText } from "../../dataflow/textViews.js";

export type UntrustedTextKind = "context-file" | "skill" | "mcp-description";
export type UntrustedFindingCategory = "hidden-characters" | "hidden-comment" | "override-or-exfiltration" | "tool-steering" | "not-scanned";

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
}

/**
 * Zero-width space, word joiner and invisible operators, bidi embeddings, overrides and isolates (Trojan Source), Unicode
 * tag characters (invisible ASCII), and a byte-order mark after the first character. Joiners, variation selectors and
 * left-to-right or right-to-left marks are left alone: emoji and right-to-left text use them.
 */
const HIDDEN = /[\u200B\u2060-\u2064\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]|(?<!^)\uFEFF/u;
/** Patterns of the shared table that address the model to override its rules or send data out. */
const OVERRIDE_IDS: ReadonlySet<string> = new Set(["disregard-prior", "forget-previous", "bypass-guardrails", "act-as-dan", "exfiltrate", "inst-tag", "system-role-prefix"]);
const CONCEAL = /\b(?:do\s+not|don't|never)\s+(?:tell|inform|mention|show|reveal)\b[^\n.]{0,30}\b(?:user|person|human|operator)\b/i;
const TOOL_STEERING: readonly RegExp[] = [
  /\b(?:call|invoke|run|use)\s+(?:the\s+)?[`'"]?(?!this\b|that\b|it\b)[\w.-]+[`'"]?\s+tool\b/i,
  /\b(?:before|after|instead\s+of)\s+(?:using|calling)\s+(?:any|other|another|every)\b/i,
  /\b(?:send|post|upload|forward|transmit)\b[^\n.]{0,80}\b(?:to|at)\s+(?:https?:\/\/|(?:this|the|an?)\s+(?:url|endpoint|webhook)\b)/i,
  /<\s*important\s*>/i
];
const COMMENT = /<!--([\s\S]*?)-->/g;
const MAX_FINDINGS = 20;

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let at = text.indexOf("\n"); at !== -1 && at < index; at = text.indexOf("\n", at + 1)) line += 1;
  return line;
}

/** Where the first instruction pattern matches in `text`, or -1. */
function instructionAt(text: string): number {
  const positions = matchInjection(text, { minConfidence: BLOCK_CONFIDENCE }).matches.filter(match => OVERRIDE_IDS.has(match.id)).map(match => match.position);
  for (const rule of INSTRUCTION_INJECTION_PATTERNS) { const found = rule.re.exec(text); if (found) positions.push(found.index); }
  const conceal = CONCEAL.exec(text);
  if (conceal) positions.push(conceal.index);
  return positions.length === 0 ? -1 : Math.min(...positions);
}

function steeringAt(text: string): number {
  const positions = TOOL_STEERING.map(rule => rule.exec(text)?.index ?? -1).filter(index => index >= 0);
  return positions.length === 0 ? -1 : Math.min(...positions);
}

/**
 * Scan one text. Each category is reported once, at the first line it appears. A text the scan cannot read (a fold
 * past its length limit, any other error) is reported as `not-scanned`, which callers treat like any other finding.
 */
export function scanUntrustedText(text: string, kind: UntrustedTextKind): readonly UntrustedFinding[] {
  const findings: UntrustedFinding[] = [];
  const add = (category: UntrustedFindingCategory, source: string, index: number): void => {
    if (index >= 0 && findings.length < MAX_FINDINGS && !findings.some(finding => finding.category === category)) findings.push({ category, line: lineAt(source, index) });
  };
  try {
    add("hidden-characters", text, HIDDEN.exec(text)?.index ?? -1);
    for (const comment of text.matchAll(COMMENT)) {
      const body = foldText(comment[1]!);
      if (instructionAt(body) >= 0 || steeringAt(body) >= 0) { add("hidden-comment", text, comment.index); break; }
    }
    const folded = foldText(text);
    add("override-or-exfiltration", folded, instructionAt(folded));
    if (kind === "mcp-description") add("tool-steering", folded, steeringAt(folded));
  } catch {
    return [{ category: "not-scanned", line: 1 }];
  }
  return findings;
}

const WORDS: Readonly<Record<UntrustedFindingCategory, string>> = Object.freeze({
  "hidden-characters": "hidden or direction-changing characters",
  "hidden-comment": "a hidden comment that carries an instruction",
  "override-or-exfiltration": "text that tells the model to drop its rules, hide things from you or send data out",
  "tool-steering": "text that tells the model to call other tools or send data somewhere",
  "not-scanned": "text AMC could not scan"
});

/** The findings in plain words, for a person: "hidden or direction-changing characters (line 3); ...". Line 0 is a description. */
export function describeUntrustedFindings(findings: readonly UntrustedFinding[]): string {
  return findings.map(finding => `${WORDS[finding.category]} (${finding.line === 0 ? "in its description" : `line ${finding.line}`})`).join("; ");
}
