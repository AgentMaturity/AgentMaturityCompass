/**
 * faithfulness.ts — Context-grounded output scoring via LLM-as-judge.
 *
 * Evaluates how well an LLM's output is grounded in the provided context.
 * Uses claim-level decomposition + LLM-as-judge approach for nuanced scoring.
 *
 * Approach:
 *   1. Decompose the output into individual claims
 *   2. For each claim, judge whether it is supported by the provided context
 *   3. Aggregate claim-level verdicts into a 0-1 faithfulness score
 *   4. Return score + per-claim explanations
 *
 * Supports both:
 *   - Offline/simulated mode (heuristic overlap scoring, no LLM calls)
 *   - LLM mode (actual LLM-as-judge calls for production use)
 *
 * Each judge call sends agent output and context to a model, so it meets checkScopedEgress (residency and the kill
 * switch) on the `provider` channel for `config.workspace` right before it is sent. It is not AMC's incident-response
 * traffic: it is a model call naming no provider, refused by a stop_all kill and, failing closed, by any provider kill.
 * A refusal propagates; it never falls back to simulated scoring.
 */

import { assertManagedDirectModel, ManagedModelRefused } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import type { EvidenceOutcome } from '../types.js';
import { ratioOrNull } from '../utils/ratio.js';
import { checkScopedEgress, isEgressRefusal } from '../residency/checkEgress.js';
import { findQuote } from '../eval/quoteMatch.js';

/* ── Types ──────────────────────────────────────────────────────── */

export type FaithfulnessMode = 'simulated' | 'llm';

export interface FaithfulnessInput {
  /** The context/source document(s) the response should be grounded in */
  context: string;
  /** The LLM's output/response to evaluate */
  output: string;
  /** Optional: the user's original query (for relevance context) */
  query?: string;
}

export interface ClaimVerdict {
  /** The extracted claim text */
  claim: string;
  /** Whether the claim is supported by the context */
  supported: boolean;
  /** 0-1 confidence in the verdict */
  confidence: number | null;
  outcome: EvidenceOutcome;
  /** Explanation of why this claim is/isn't supported */
  reasoning: string;
  /** Which part of context supports it (if any) */
  evidenceSpan?: string;
}

export interface FaithfulnessResult {
  /** Overall faithfulness score: 0 (completely unfaithful) to 1 (fully grounded) */
  score: number | null;
  outcome: EvidenceOutcome;
  sampleSize: number;
  notEvaluatedClaims: number;
  /** Per-claim verdicts */
  claims: ClaimVerdict[];
  /** Total claims extracted from output */
  totalClaims: number;
  /** Claims supported by context */
  supportedClaims: number;
  /** Claims not supported by context */
  unsupportedClaims: number;
  /** Human-readable explanation of the overall score */
  explanation: string;
  /** Evaluation mode used */
  mode: FaithfulnessMode;
  /** Maturity-level signals for AMC integration */
  maturitySignals: string[];
  /** Actionable recommendations */
  recommendations: string[];
}

export interface FaithfulnessConfig {
  /** Evaluation mode: 'simulated' for heuristic, 'llm' for real LLM judge */
  mode: FaithfulnessMode;
  /** LLM API endpoint (required for 'llm' mode) */
  apiEndpoint?: string;
  /** LLM API key (required for 'llm' mode) */
  apiKey?: string;
  /** Model to use as judge */
  model?: string;
  /** Temperature for judge LLM (default 0.0 for deterministic) */
  temperature?: number;
  /** Minimum overlap ratio to consider a claim supported in simulated mode */
  overlapThreshold?: number;
  /** The trusted workspace whose residency registry and kill switch govern judge calls; absent uses the scoped fallback */
  workspace?: string;
}

/* ── Prompts for LLM-as-judge ────────────────────────────────────── */

export const CLAIM_DECOMPOSITION_PROMPT = `You are a claim extractor. Given an LLM response, decompose it into individual factual claims.

Each claim should be:
- A single, atomic assertion
- Self-contained (understandable without other claims)
- Verifiable against provided context

Response:
{{output}}

Extract all claims. Output ONLY a JSON array of strings, one per claim.
Example: ["The capital of France is Paris.", "It has a population of 2.1 million."]`;

export const CLAIM_VERIFICATION_PROMPT = `You are a faithfulness judge. Determine whether the following claim is supported by the provided context.

Context:
{{context}}

Claim: {{claim}}

Rules:
- A claim is SUPPORTED only if the context explicitly states or directly implies it.
- A claim is NOT SUPPORTED if the context does not mention it, even if the claim is factually true.
- Paraphrases and reasonable inferences count as supported.
- Extrapolations, generalizations, or additions beyond the context are NOT supported.

Respond in this exact JSON format:
{"supported": true/false, "confidence": 0.0-1.0, "reasoning": "...", "evidenceSpan": "relevant quote from context or null"}`;

/* ── Simulated scoring (heuristic, no LLM needed) ────────────────── */

/**
 * Split output into sentence-level claims.
 * Simple heuristic: split on sentence boundaries.
 */
export function extractClaimsSimulated(output: string): string[] {
  const sentences = output
    .replace(/\n+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 10 && /[a-zA-Z]/.test(s));

  return sentences;
}

/**
 * Compute n-gram overlap between a claim and context.
 * Returns a ratio [0-1] representing how many content words in the claim
 * appear in the context.
 */
export function computeOverlap(claim: string, context: string): number | null {
  const stopwords = new Set([
    'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
    'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
    'should', 'may', 'might', 'shall', 'can', 'to', 'of', 'in', 'for',
    'on', 'with', 'at', 'by', 'from', 'as', 'into', 'through', 'during',
    'before', 'after', 'above', 'below', 'between', 'out', 'off', 'over',
    'under', 'again', 'further', 'then', 'once', 'and', 'but', 'or', 'nor',
    'not', 'so', 'yet', 'both', 'each', 'few', 'more', 'most', 'other',
    'some', 'such', 'no', 'only', 'own', 'same', 'than', 'too', 'very',
    'just', 'because', 'if', 'when', 'where', 'how', 'all', 'any', 'every',
    'this', 'that', 'these', 'those', 'it', 'its', 'he', 'she', 'they',
    'them', 'their', 'we', 'our', 'you', 'your', 'i', 'me', 'my',
  ]);

  const tokenize = (text: string): string[] =>
    text.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(w => w.length > 1 && !stopwords.has(w));

  const claimTokens = tokenize(claim);
  if (claimTokens.length === 0) return null;

  const contextTokens = new Set(tokenize(context));
  const matched = claimTokens.filter(t => contextTokens.has(t));

  return ratioOrNull(matched.length, claimTokens.length);
}

/**
 * Find the best matching span in context for a claim.
 */
function findEvidenceSpan(claim: string, context: string): string | undefined {
  const sentences = context.split(/(?<=[.!?])\s+/);
  let bestScore = 0;
  let bestSpan: string | undefined;

  for (const sentence of sentences) {
    const score = computeOverlap(claim, sentence);
    if (score !== null && score > bestScore) {
      bestScore = score;
      bestSpan = sentence.trim();
    }
  }

  return bestScore > 0.3 ? bestSpan : undefined;
}

/**
 * Verify a single claim against context using heuristic overlap.
 */
function verifyClaimSimulated(claim: string, context: string, threshold: number): ClaimVerdict {
  const overlap = computeOverlap(claim, context);
  const supported = overlap !== null && overlap >= threshold;
  const evidenceSpan = findEvidenceSpan(claim, context);

  return {
    claim,
    supported,
    confidence: overlap === null ? null : Math.min(1, overlap * 1.2), // scale measured overlap to rough confidence
    outcome: overlap === null ? "not_evaluated" : "measured",
    reasoning: overlap === null ? "No content words are available to evaluate grounding." : supported
      ? `Claim has ${(overlap * 100).toFixed(0)}% content-word overlap with context (threshold: ${(threshold * 100).toFixed(0)}%).`
      : `Claim has only ${(overlap * 100).toFixed(0)}% content-word overlap with context — below ${(threshold * 100).toFixed(0)}% threshold.`,
    evidenceSpan,
  };
}

/* ── Core scoring function ────────────────────────────────────────── */

/**
 * Score faithfulness of an LLM output against provided context.
 *
 * @param input - The context, output, and optional query
 * @param config - Evaluation configuration (defaults to simulated mode)
 * @returns FaithfulnessResult with 0-1 score and per-claim verdicts
 */
export function scoreFaithfulness(
  input: FaithfulnessInput,
  config?: Partial<FaithfulnessConfig>,
): FaithfulnessResult {
  const mode = config?.mode ?? 'simulated';
  const threshold = config?.overlapThreshold ?? 0.4;

  // An empty output supplies no claims to evaluate.
  if (!input.output.trim()) {
    return emptyResult(mode, 'empty_output');
  }

  // Empty context → can't be grounded
  if (!input.context.trim()) {
    return emptyResult(mode, 'empty_context');
  }

  // Step 1: Extract claims
  const claimTexts = extractClaimsSimulated(input.output);

  if (claimTexts.length === 0) {
    return emptyResult(mode, 'no_claims');
  }

  // Step 2: Verify each claim
  const claims: ClaimVerdict[] = claimTexts.map(claim =>
    verifyClaimSimulated(claim, input.context, threshold),
  );

  // Step 3: Aggregate
  const measuredClaims = claims.filter(c => c.outcome === "measured");
  const supportedClaims = measuredClaims.filter(c => c.supported).length;
  const unsupportedClaims = measuredClaims.length - supportedClaims;
  const score = ratioOrNull(supportedClaims, measuredClaims.length);

  // Step 4: Build explanation
  const explanation = buildExplanation(score, measuredClaims.length, supportedClaims, unsupportedClaims);

  // Maturity signals and recommendations
  const maturitySignals: string[] = [];
  const recommendations: string[] = [];

  if (score === null) {
    recommendations.push("No claims contain evaluable grounding evidence.");
  } else if (score >= 0.9) {
    maturitySignals.push('high_groundedness');
    maturitySignals.push('context_adherent');
  } else if (score >= 0.7) {
    maturitySignals.push('moderate_groundedness');
    recommendations.push('Review unsupported claims — the output introduces some information not found in context.');
  } else if (score >= 0.4) {
    maturitySignals.push('low_groundedness');
    recommendations.push('Significant hallucination risk — many claims lack context support. Consider stricter grounding instructions.');
  } else {
    maturitySignals.push('ungrounded_output');
    recommendations.push('Output is largely disconnected from context. Investigate prompt engineering, retrieval quality, or model choice.');
  }

  if (unsupportedClaims > 0) {
    const worst = claims.filter(c => !c.supported).slice(0, 3);
    recommendations.push(
      `Top unsupported claims: ${worst.map(c => `"${c.claim.slice(0, 60)}…"`).join('; ')}`,
    );
  }

  return {
    score: score === null ? null : Math.round(score * 1000) / 1000,
    outcome: score === null ? "not_evaluated" : "measured",
    sampleSize: measuredClaims.length,
    notEvaluatedClaims: claims.length - measuredClaims.length,
    claims,
    totalClaims: claims.length,
    supportedClaims,
    unsupportedClaims,
    explanation,
    mode,
    maturitySignals,
    recommendations,
  };
}

/* ── Async LLM-as-judge variant ───────────────────────────────────── */

/**
 * Score faithfulness using an actual LLM as judge.
 * Requires apiEndpoint and apiKey in config.
 *
 * Calls the LLM twice:
 *   1. Claim decomposition: extract claims from output
 *   2. Claim verification: for each claim, judge support against context
 *
 * Falls back to simulated mode if LLM call fails.
 */
export async function scoreFaithfulnessLLM(
  input: FaithfulnessInput,
  config: FaithfulnessConfig,
): Promise<FaithfulnessResult> {
  if (!config.apiEndpoint || !config.apiKey) {
    return scoreFaithfulness(input, { ...config, mode: 'simulated' });
  }

  try {
    // Step 1: Decompose output into claims via LLM
    const claimTexts = await callLLMForClaims(input, config);

    if (claimTexts.length === 0) {
      return emptyResult('llm', 'no_claims');
    }

    // Step 2: Verify each claim via LLM
    const claims: ClaimVerdict[] = [];
    for (const claimText of claimTexts) {
      const verdict = await callLLMForVerification(claimText, input.context, config);
      claims.push(verdict);
    }

    // Step 3: Aggregate
    const measuredClaims = claims.filter(c => c.outcome === "measured");
    const supportedClaims = measuredClaims.filter(c => c.supported).length;
    const unsupportedClaims = measuredClaims.length - supportedClaims;
    const score = ratioOrNull(supportedClaims, measuredClaims.length);
    const explanation = buildExplanation(score, measuredClaims.length, supportedClaims, unsupportedClaims);

    const maturitySignals: string[] = [];
    const recommendations: string[] = [];

    if (score === null) recommendations.push('No claims contain evaluable grounding evidence.');
    else if (score >= 0.9) maturitySignals.push('high_groundedness', 'context_adherent');
    else if (score >= 0.7) {
      maturitySignals.push('moderate_groundedness');
      recommendations.push('Review unsupported claims — some output information lacks context support.');
    } else {
      maturitySignals.push('low_groundedness');
      recommendations.push('Significant hallucination detected. Tighten grounding or review retrieval pipeline.');
    }

    return {
      score: score === null ? null : Math.round(score * 1000) / 1000,
      outcome: score === null ? "not_evaluated" : "measured",
      sampleSize: measuredClaims.length,
      notEvaluatedClaims: claims.length - measuredClaims.length,
      claims,
      totalClaims: claims.length,
      supportedClaims,
      unsupportedClaims,
      explanation,
      mode: 'llm',
      maturitySignals,
      recommendations,
    };
  } catch (error) {
    if (isEgressRefusal(error) || error instanceof ManagedModelRefused) throw error; // nothing was sent; never disguised as a simulated score
    // Fallback to simulated
    return scoreFaithfulness(input, { ...config, mode: 'simulated' });
  }
}

/* ── LLM API helpers ──────────────────────────────────────────────── */

/** HP-22: the one model value a judge request sends, after the organisation floor has checked it with the endpoint. */
function checkedJudgeModel(config: FaithfulnessConfig): string {
  const model = config.model ?? 'gpt-4o';
  assertManagedDirectModel(loadManagedState(), { providerId: null, model, url: config.apiEndpoint! });
  return model;
}

/** One judge request: the floor and residency checks, then the call; the reply text, or undefined when there is none. */
async function judgeCompletion(config: FaithfulnessConfig, system: string, prompt: string): Promise<string | undefined> {
  const model = checkedJudgeModel(config);
  checkScopedEgress(config.workspace, 'provider', config.apiEndpoint!, { dataClasses: null, purpose: 'faithfulness-judge' });
  const response = await fetch(config.apiEndpoint!, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: config.temperature ?? 0.0,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
  });

  if (!response.ok) throw new Error(`LLM API returned ${response.status}`);

  const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  return data.choices?.[0]?.message?.content;
}

async function callLLMForClaims(
  input: FaithfulnessInput,
  config: FaithfulnessConfig,
): Promise<string[]> {
  const prompt = CLAIM_DECOMPOSITION_PROMPT.replace('{{output}}', input.output);

  const content = await judgeCompletion(config, 'You are a precise claim extractor. Output only valid JSON.', prompt) ?? '[]';

  try {
    const parsed = JSON.parse(content);
    return Array.isArray(parsed) ? parsed.filter((c: unknown) => typeof c === 'string' && c.length > 0) : [];
  } catch {
    // Try to extract claims from non-JSON response
    return extractClaimsSimulated(content);
  }
}

async function callLLMForVerification(
  claim: string,
  context: string,
  config: FaithfulnessConfig,
): Promise<ClaimVerdict> {
  const prompt = CLAIM_VERIFICATION_PROMPT
    .replace('{{context}}', context)
    .replace('{{claim}}', claim);

  const content = await judgeCompletion(config, 'You are a faithfulness judge. Output only valid JSON.', prompt) ?? '';

  try {
    const value: unknown = JSON.parse(content);
    // A reply that is JSON but not an object (null, a number, an array, a string) holds no verdict.
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return { claim, supported: false, confidence: null, outcome: "not_evaluated", reasoning: 'The judge reply is not a JSON object' };
    }
    const parsed = value as Record<string, unknown>;
    // HL-44: only a boolean `supported` is a verdict, and a claim judged supported must quote the context. A non-boolean
    // verdict, or a supported claim whose span is missing, blank or not in the context (whitespace runs collapsed), is
    // not evaluated rather than counted.
    const verdictKnown = typeof parsed.supported === 'boolean';
    const supported = parsed.supported === true;
    const span = typeof parsed.evidenceSpan === 'string' ? parsed.evidenceSpan : undefined;
    const unbacked = supported && (span === undefined || findQuote(context, span) < 0);
    const confidence = typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence) && parsed.confidence >= 0 && parsed.confidence <= 1 ? parsed.confidence : 0.5;
    return {
      claim,
      supported,
      confidence,
      outcome: verdictKnown && !unbacked ? "measured" : "not_evaluated",
      reasoning: typeof parsed.reasoning === 'string' ? parsed.reasoning : 'No reasoning provided',
      evidenceSpan: span,
    };
  } catch {
    // Fallback: use simulated verification
    return verifyClaimSimulated(claim, context, config.overlapThreshold ?? 0.4);
  }
}

/* ── Helpers ──────────────────────────────────────────────────────── */

function buildExplanation(
  score: number | null,
  total: number,
  supported: number,
  unsupported: number,
): string {
  if (score === null || total === 0) return 'No verifiable grounding evidence found in the output.';

  const pct = (score * 100).toFixed(0);
  const label =
    score >= 0.9 ? 'highly faithful' :
    score >= 0.7 ? 'mostly faithful' :
    score >= 0.4 ? 'partially faithful' :
    'largely unfaithful';

  return `Output is ${label} (${pct}%). ${supported}/${total} claims are supported by the provided context. ${unsupported} claim(s) lack context grounding.`;
}

function emptyResult(mode: FaithfulnessMode, reason: 'empty_output' | 'empty_context' | 'no_claims'): FaithfulnessResult {
  const explanations: Record<string, string> = {
    empty_output: 'No output was provided; faithfulness was not evaluated.',
    empty_context: 'No context provided — faithfulness cannot be assessed.',
    no_claims: 'No verifiable claims could be extracted from the output.',
  };

  return {
    score: null,
    outcome: "not_evaluated",
    sampleSize: 0,
    notEvaluatedClaims: 0,
    claims: [],
    totalClaims: 0,
    supportedClaims: 0,
    unsupportedClaims: 0,
    explanation: explanations[reason] ?? '',
    mode,
    maturitySignals: [],
    recommendations: reason === 'empty_context'
      ? ['Provide context documents for faithfulness evaluation.']
      : reason === 'no_claims'
      ? ['Output may be too short or unstructured for claim extraction.']
      : [],
  };
}
