/**
 * Race — Multi-model fan-out and best-of-N selection (AMC-428)
 *
 * Fans a single request out to N model endpoints in parallel,
 * scores all responses via micro-score, and returns the best one.
 * Integrates as a SteerStage that replaces the single-model path.
 *
 * Candidates are model endpoints reached directly, not through the gateway, so every candidate URL meets
 * checkScopedEgress (residency and the kill switch, `provider` channel) before any is sent: one refusal refuses the
 * whole race, typed, rather than letting the other candidates win by fallback.
 */

import { assertManagedDirectModel, ManagedModelRefused } from "../managed/managedFloor.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { checkScopedEgress } from "../residency/checkEgress.js";
import type { SteerStage, SteerRequestContext, SteerResponseContext } from "./types.js";
import { microScore, type MicroScoreResult, type MicroScoreOptions } from "./microScore.js";

// ── Types ──────────────────────────────────────────────────────────────────

export interface RaceCandidate {
  id: string;
  url: string;
  /** Override headers for this candidate (e.g., different API key) */
  headers?: Record<string, string>;
  /** Override body fields (e.g., model name) */
  bodyOverrides?: Record<string, unknown>;
}

export interface RaceResult {
  winnerId: string;
  winnerScore: MicroScoreResult;
  candidates: Array<{
    id: string;
    score: MicroScoreResult;
    latencyMs: number;
    error?: string;
  }>;
  totalLatencyMs: number;
}

export interface RaceOptions {
  candidates: RaceCandidate[];
  /** Scoring options forwarded to microScore */
  scoring?: MicroScoreOptions;
  /** Timeout per candidate in ms (default 30_000) */
  timeoutMs?: number;
  /** If true, return fastest response above threshold instead of best score */
  fastestAboveThreshold?: number;
  /** Trusted workspace for the egress check; absent uses the scoped fallback (ALS scope, else an unregulated cwd only). */
  workspace?: string;
  /** The calling agent; wrapFetch sets its own, never a value from the request. */
  agentId?: string;
}

// ── Core race logic ────────────────────────────────────────────────────────

function extractResponseText(body: Record<string, unknown>): string {
  // OpenAI
  if (Array.isArray(body.choices)) {
    const first = (body.choices as Array<Record<string, unknown>>)[0];
    const msg = first?.message as Record<string, unknown> | undefined;
    if (msg && typeof msg.content === "string") return msg.content;
  }
  // Anthropic
  if (Array.isArray(body.content)) {
    const first = (body.content as Array<Record<string, unknown>>)[0];
    if (first && typeof first.text === "string") return first.text;
  }
  return "";
}

/** The exact body a candidate is sent: the base body, or the base merged with the candidate's overrides. */
function candidateBody(candidate: RaceCandidate, baseInit: RequestInit, baseBody: Record<string, unknown> | null): string | undefined {
  return baseBody && candidate.bodyOverrides ? JSON.stringify({ ...baseBody, ...candidate.bodyOverrides }) : baseInit.body as string | undefined;
}

/**
 * HP-22: the body a candidate is sent under an organisation floor. Without a floor it is the body as before. With one,
 * the body must be JSON with no repeated key, its model is checked, and the re-serialised parsed body is what is sent,
 * so the bytes the provider reads are the bytes the floor checked. Throws ManagedModelRefused otherwise.
 */
function floorCheckedBody(candidate: RaceCandidate, baseInit: RequestInit, baseBody: Record<string, unknown> | null): string | undefined {
  const state = loadManagedState();
  const text = candidateBody(candidate, baseInit, baseBody);
  if (state.state === "none") return text;
  let parsed: unknown = null;
  if (typeof text === "string") {
    try {
      parsed = JSON.parse(text);
      assertNoDuplicateJsonKeys(text);
    } catch (error) {
      throw new ManagedModelRefused(`managed-floor: the request body for ${candidate.url} is not JSON with one value per key (${error instanceof Error ? error.message : String(error)}), so it is not sent; a repeated key could be read two ways`);
    }
  }
  const model = (parsed as { model?: unknown } | null)?.model;
  assertManagedDirectModel(state, { providerId: null, model: typeof model === "string" ? model : null, url: candidate.url });
  return parsed === null ? text : JSON.stringify(parsed);
}

async function fetchCandidate(
  candidate: RaceCandidate,
  baseInit: RequestInit,
  bodyStr: string | undefined,
  timeoutMs: number,
): Promise<{ body: Record<string, unknown>; latencyMs: number }> {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers = new Headers(baseInit.headers);
    if (candidate.headers) {
      for (const [k, v] of Object.entries(candidate.headers)) {
        headers.set(k, v);
      }
    }

    const response = await fetch(candidate.url, {
      ...baseInit,
      headers,
      body: bodyStr,
      // A 3xx is never followed: the egress check covered only the candidate URL.
      redirect: baseInit.redirect === "error" ? "error" : "manual",
      signal: controller.signal,
    });

    const body = (await response.json()) as Record<string, unknown>;
    return { body, latencyMs: Date.now() - start };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Race multiple candidates and return the best response.
 */
export async function raceModels(
  init: RequestInit,
  options: RaceOptions,
): Promise<RaceResult> {
  const startTime = Date.now();
  const timeoutMs = options.timeoutMs ?? 30_000;

  let baseBody: Record<string, unknown> | null = null;
  if (typeof init.body === "string") {
    try {
      baseBody = JSON.parse(init.body) as Record<string, unknown>;
    } catch {
      // non-JSON body
    }
  }

  // Synchronous and before the first dispatch, so a refusal sends nothing to any candidate.
  const bodies = new Map<RaceCandidate, string | undefined>();
  for (const candidate of options.candidates) {
    bodies.set(candidate, floorCheckedBody(candidate, init, baseBody)); // HP-22: what is checked is what is sent
    checkScopedEgress(options.workspace, "provider", candidate.url,
      { ...(options.agentId === undefined ? {} : { agentId: options.agentId }), dataClasses: null, purpose: "steer-race" });
  }
  const results = await Promise.allSettled(
    options.candidates.map((candidate) =>
      fetchCandidate(candidate, init, bodies.get(candidate), timeoutMs).then(
        ({ body, latencyMs }) => {
          const text = extractResponseText(body);
          const score = microScore(text, options.scoring);
          return { id: candidate.id, score, latencyMs, body };
        },
      ),
    ),
  );

  const candidates: RaceResult["candidates"] = results.map((r, i) => {
    if (r.status === "fulfilled") {
      return {
        id: r.value.id,
        score: r.value.score,
        latencyMs: r.value.latencyMs,
      };
    }
    return {
      id: options.candidates[i]!.id,
      score: microScore("", options.scoring),
      latencyMs: 0,
      error: r.reason instanceof Error ? r.reason.message : String(r.reason),
    };
  });

  // Select winner
  let winner = candidates[0]!;
  if (options.fastestAboveThreshold !== undefined) {
    const threshold = options.fastestAboveThreshold;
    const qualifying = candidates
      .filter((c) => !c.error && c.score.composite >= threshold)
      .sort((a, b) => a.latencyMs - b.latencyMs);
    if (qualifying.length > 0) {
      winner = qualifying[0]!;
    } else {
      // Fallback to best score
      winner = [...candidates].sort(
        (a, b) => b.score.composite - a.score.composite,
      )[0]!;
    }
  } else {
    winner = [...candidates].sort(
      (a, b) => b.score.composite - a.score.composite,
    )[0]!;
  }

  return {
    winnerId: winner.id,
    winnerScore: winner.score,
    candidates,
    totalLatencyMs: Date.now() - startTime,
  };
}

/**
 * Create a SteerStage that races multiple model endpoints.
 * NOTE: This stage is request-level — it replaces the normal fetch.
 * Attach race metadata for downstream stages to consume.
 */
export function createRaceStage(options: RaceOptions): SteerStage {
  return {
    id: "race",
    enabled: true,
    onRequest: async (
      context: SteerRequestContext,
    ): Promise<SteerRequestContext> => {
      // Tag the context so the runtime knows to use race logic
      return {
        ...context,
        metadata: {
          ...context.metadata,
          raceOptions: options,
        },
      };
    },
  };
}
