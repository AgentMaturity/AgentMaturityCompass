/**
 * apiHelpers.ts — Shared utilities for API route handlers.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { ZodError, type ZodType } from "zod";
import type { ClaimFields } from "../claims/eligibility/index.js";
import { RunReportReadError } from "../diagnostic/runReportReadError.js";
import { refusedNameWords } from "../utils/pathSafety.js";
import { AGENT_MODE_ANSWER, isAgentModeRefusal } from "../mode/mode.js";
import { answerJson } from "../utils/answerJson.js";
import { PASTED_MESSAGE } from "../importers/bringTypes.js";
import { AgentNotNamedError } from "../fleet/chosenAgent.js";
import { StartingFileKeptError } from "../utils/readWholeFile.js";
import { ensureRequestContext, logApiError, requestContextOf } from "./requestContext.js";

const MAX_JSON_BODY_BYTES = 1_048_576;
const BODY_TOO_LARGE = `JSON body exceeds ${MAX_JSON_BODY_BYTES} bytes`;
const INTERNAL_SERVER_ERROR = "Internal server error";
const oversizedBodies = new WeakSet<IncomingMessage>();
const requestOf = new WeakMap<ServerResponse, IncomingMessage>();
const DANGEROUS_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export class RequestBodyError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "RequestBodyError";
    this.statusCode = statusCode;
  }
}

export function isRequestBodyError(value: unknown): value is RequestBodyError {
  return value instanceof RequestBodyError;
}

function sanitizeParsedJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeParsedJson(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (DANGEROUS_JSON_KEYS.has(key)) {
        continue;
      }
      out[key] = sanitizeParsedJson(nested);
    }
    return out;
  }
  return value;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const rejectOnce = (error: unknown): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(error);
    };

    req.on("data", (chunk: Buffer | string) => {
      if (settled) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      totalBytes += buf.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        oversizedBodies.add(req);
        rejectOnce(new RequestBodyError(BODY_TOO_LARGE, 413));
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });

    req.on("error", (error) => {
      rejectOnce(error);
    });
  });
}

/* ── Parse JSON body ─────────────────────────────────────────────── */

export async function bodyJson<T = unknown>(req: IncomingMessage): Promise<T> {
  const raw = await readBody(req);
  if (raw.trim().length === 0) {
    return {} as T;
  }
  let parsed: unknown;
  try {
    parsed = sanitizeParsedJson(JSON.parse(raw));
  } catch {
    throw new RequestBodyError("Invalid JSON body");
  }
  if (parsed === null) throw new RequestBodyError("The body has to be a JSON object");
  return parsed as T;
}

export async function bodyJsonSchema<T>(req: IncomingMessage, schema: ZodType<T>): Promise<T> {
  try {
    const parsed = await bodyJson<unknown>(req);
    return schema.parse(parsed);
  } catch (error) {
    if (error instanceof ZodError) {
      const detail = error.issues[0]?.message ?? "request schema mismatch";
      throw new RequestBodyError(`Invalid request body: ${detail}`);
    }
    throw error;
  }
}

/** For a route that signs what an owner saw: every option stands in the body, so none can come in through the address. */
export function bodyWithoutQuery<T>(req: IncomingMessage, schema: ZodType<T>): Promise<T> {
  if (new URL(req.url ?? "/", "http://studio").searchParams.size > 0)
    throw new RequestBodyError("Send options in the JSON body. Query options are not accepted.");
  return bodyJsonSchema(req, schema);
}

/* ── Query parameter extraction ──────────────────────────────────── */

export function queryParam(url: string, key: string): string | undefined {
  const idx = url.indexOf('?');
  if (idx === -1) return undefined;
  const params = new URLSearchParams(url.slice(idx + 1));
  return params.get(key) ?? undefined;
}

/* ── Path parameter extraction (/api/v1/foo/:id) ─────────────────── */

export function pathParam(pathname: string, template: string): Record<string, string> | null {
  const tParts = template.split('/');
  const pParts = pathname.split('/');
  if (tParts.length !== pParts.length) return null;

  const params: Record<string, string> = {};
  for (let i = 0; i < tParts.length; i++) {
    if (tParts[i]!.startsWith(':')) {
      params[tParts[i]!.slice(1)] = pParts[i]!;
    } else if (tParts[i] !== pParts[i]) {
      return null;
    }
  }
  return params;
}

/* ── Response helpers ────────────────────────────────────────────── */

type ResultLabeller = (data: unknown) => { data: unknown; claim?: ClaimFields };
const resultLabellers = new WeakMap<ServerResponse, ResultLabeller>();

/** Set by the dispatcher for routes in resultRouteRegistry.ts, so every success on them carries a claim. */
export function labelResultsOn(res: ServerResponse, labeller: ResultLabeller): void {
  resultLabellers.set(res, labeller);
}

/**
 * One body limit for every /api/v1 route (P1-55): a declared oversize is refused before any handler parses, and a
 * streamed one makes apiError answer 413 whatever status the route's own catch chose. Only a message of a chat has more
 * room, and its route counts the bytes itself.
 */
export function admitRequestBody(req: IncomingMessage, res: ServerResponse, most = MAX_JSON_BODY_BYTES): boolean {
  requestOf.set(res, req);
  if (!(Number(req.headers?.["content-length"]) > most)) return true;
  apiError(res, 413, `JSON body exceeds ${most} bytes`);
  return false;
}

export function noStoreError(res: ServerResponse, status: number, code: string, message: string): true {
  res.writeHead(status, { "Content-Type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify({ ok: false, error: message, code }));
  return true;
}

export function apiSuccess(res: ServerResponse, data: unknown, status = 200): void {
  const labelled = resultLabellers.get(res)?.(data) ?? { data };
  const requestId = requestContextOf(res)?.requestId;
  res.writeHead(status, requestId ? { 'Content-Type': 'application/json', 'X-Request-Id': requestId } : { 'Content-Type': 'application/json' });
  res.end(answerJson(res, status, { ok: true, data: labelled.data, ...labelled.claim }));
}

/** A 500 body never carries the message: it goes to the log line as detail, with the request id that links them. */
function writeError(res: ServerResponse, status: number, message: string, detail: unknown, errorCode?: string, words500 = INTERNAL_SERVER_ERROR): void {
  if (status !== 403 && isAgentModeRefusal(detail)) { writeError(res, AGENT_MODE_ANSWER.status, AGENT_MODE_ANSWER.error, detail, AGENT_MODE_ANSWER.code); return; }
  // An id or a new name that a store refused is the caller's input: every route says it in the same words.
  const refused = status === 500 || (status === 400 && errorCode === undefined) ? refusedNameWords(detail) : null;
  if (refused !== null) { writeError(res, 400, refused, detail, "BAD_INPUT"); return; }
  const { requestId } = ensureRequestContext(res);
  const req = requestOf.get(res);
  const oversized = req !== undefined && oversizedBodies.has(req);
  const code = oversized ? 413 : status;
  const paste = code === 413 && req?.method === "POST" && req.url?.split("?")[0] === "/api/v1/bring/pasted";
  const error = paste ? PASTED_MESSAGE : oversized ? BODY_TOO_LARGE : code === 500 ? words500 : message;
  res.writeHead(code, { 'Content-Type': 'application/json', 'X-Request-Id': requestId });
  res.end(answerJson(res, code, { ok: false, error, ...(paste ? { code: "PASTED_TOO_LONG" } : errorCode === undefined || code !== status ? {} : { code: errorCode }), requestId }));
  logApiError(res, code, error, code === 500 || detail !== message ? detail : undefined);
}

/** `code`, when given, is a stable machine-readable reason a client can match instead of the message text. */
export function apiError(res: ServerResponse, status: number, message: string, code?: string, detail: unknown = message): void {
  writeError(res, status, message, detail, code);
}

/** The status for a starting file that could not be written: 409 when the owner's own file is there and stays. */
export function startingErrorStatus(error: unknown, otherwise = 500): number {
  return error instanceof StartingFileKeptError ? 409 : otherwise;
}

/**
 * The dispatcher's last resort: a generic 500, or, once headers are out, a log line and a destroyed socket. A route can
 * give a sentence of its own that says what to do next. It is fixed text of that route, never text from the error.
 */
export function apiInternalError(res: ServerResponse, error: unknown, words = INTERNAL_SERVER_ERROR): void {
  if (res.headersSent) {
    logApiError(res, 500, words, error);
    res.destroy();
    return;
  }
  writeError(res, 500, words, error, undefined, words);
}

/** Preserve handled failures' status codes; other failures use the route fallback and log the detail (P0-55). */
export function apiRequestError(
  res: ServerResponse,
  error: unknown,
  fallback: string,
  fallbackStatus = 400
): void {
  if (isRequestBodyError(error) || error instanceof RunReportReadError) {
    apiError(res, error.statusCode, error.message);
    return;
  }
  if (error instanceof AgentNotNamedError) {
    apiError(res, error.statusCode, error.message, error.code);
    return;
  }
  writeError(res, fallbackStatus, fallback, error);
}

/* ── Method guard ────────────────────────────────────────────────── */

export function requireMethod(req: IncomingMessage, res: ServerResponse, method: string): boolean {
  if (req.method?.toUpperCase() === method.toUpperCase()) return true;
  apiError(res, 405, `Method ${req.method} not allowed, expected ${method}`);
  return false;
}
