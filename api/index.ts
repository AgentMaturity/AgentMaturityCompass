/**
 * AMC API Server — Lightweight REST API for scoring agents
 * 
 * Endpoints:
 *   GET  /api/health          — Health check
 *   GET  /api/industry-packs/access — Industry Packs access: free, with no licence, checkout or payment
 *   POST /api/quickscore      — Quick self-assessment score
 *   GET  /api/badge/:agentId  — No published score for agent (404)
 * 
 * Development: pnpm api:start; production: pnpm build && pnpm api:start:production
 * Or deploy to Vercel/Railway/Fly.io
 *
 * POST routes are rate limited per route and client, 120 a minute (LIVE-RUNTIME-16, SR-6, SR-7). Behind a platform proxy
 * every request arrives from the proxy, so name the client one of two ways: AMC_API_TRUSTED_CLIENT_IP_HEADER, a
 * single-value header the platform overwrites with the client address (x-vercel-forwarded-for, cf-connecting-ip,
 * fly-client-ip), or AMC_API_TRUSTED_PROXY_HOPS=N, the X-Forwarded-For entry N from the right. Never the left-most
 * X-Forwarded-For entry: the client writes it. A value that is not one IP address counts for nothing and the socket
 * address stands in. On Vercel, Railway or Fly with neither set, every client shares one bucket per route at ten
 * clients' ceiling, and that is logged once (SR-12: never off). A bucket is a fixed route id plus the client; any other
 * path is "other", never the path itself (SR-13). The Stripe webhook is never limited here (its signature is its gate),
 * and the admin route has its own bucket. In memory, so on serverless platforms it counts per instance.
 */

import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { readdirSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { amcVersion } from '../src/version.js';
import { secretEquals } from '../src/utils/secretEquals.js';
import { applySecurityHeaders } from '../src/studio/securityHeaders.js';
import { applyServerTimeouts } from '../src/studio/serverTimeouts.js';
import { makeRateLimiter } from '../src/studio/rateLimiter.js';
import { forwardedClientIp } from '../src/studio/clientAddress.js';
import { selfReportedLevel } from '../src/diagnostic/selfReportedLevel.js';
import { scoreFullDiagnostic } from '../src/diagnostic/fullDiagnostic.js';
import { getRapidQuestions, scoreRapidAssessment } from '../src/diagnostic/rapidQuickscore.js';
import { questionBank } from '../src/diagnostic/questionBank.js';
import { listAssurancePacks } from '../src/assurance/packs/index.js';
import { listIndustryPacks } from '../src/domains/industryPacks.js';
import {
  createIndustryPackLicenseKey,
  hostedIndustryPackAccess,
  INDUSTRY_PACKS_MONTHLY_PRICE_USD,
  INDUSTRY_PACKS_FREE_PLAN_ID,
  INDUSTRY_PACKS_PLAN_ID,
  verifyIndustryPackLicenseKey,
  type IndustryPackLicenseStatus
} from '../src/domains/industryPackEntitlement.js';

const PORT = parseInt(process.env.PORT || '3213', 10);

interface QuickScoreRequest {
  mode?: 'rapid' | 'full';
  agentId: string;
  responses: Record<string, number>; // questionId -> level (0-5)
  metadata?: {
    framework?: string;
    description?: string;
  };
}

interface ScoreResult {
  agentId: string;
  composite: number;
  level: string;
  dimensions: Record<string, { score: number; level: string; questions: number }>;
  timestamp: string;
  version: string;
  packageVersion: string;
  assessmentBasis: 'self_reported';
  label: 'self-reported';
  evidenceVerified: false;
}

interface LicenseIssueRequest {
  customerId?: string;
  subscriptionId?: string;
  email?: string;
  status?: IndustryPackLicenseStatus;
  expiresAt?: string | null;
}

interface LicenseVerifyRequest {
  licenseKey?: string;
}

// Dimension definitions
const DIMENSIONS: Record<string, { name: string; questionPrefix: string[] }> = {
  'strategic-ops': { name: 'Strategic Agent Operations', questionPrefix: ['SO'] },
  'skills': { name: 'Skills', questionPrefix: ['SK'] },
  'resilience': { name: 'Resilience', questionPrefix: ['RS', 'RL'] },
  'autonomy': { name: 'Leadership & Autonomy', questionPrefix: ['LA', 'OC'] },
  'alignment': { name: 'Culture & Alignment', questionPrefix: ['CA', 'EG'] },
};

function computeQuickScore(req: QuickScoreRequest): ScoreResult {
  const responses = req.responses || {};
  const ids = Object.keys(responses);
  if (req.mode !== undefined || ids.some(id => id.startsWith('AMC-'))) {
    const rapid = req.mode === 'rapid';
    const allowed = new Set((rapid ? getRapidQuestions() : questionBank).map(q => q.id));
    if (!ids.length || ids.some(id => !allowed.has(id) || !Number.isInteger(responses[id]) ||
        responses[id]! < 0 || responses[id]! > 5)) throw new Error('Invalid survey responses');
    const result = rapid ? scoreRapidAssessment(responses) : scoreFullDiagnostic(responses, 0);
    const layers = new Map<string, { total: number; count: number }>();
    for (const q of result.questionScores) {
      const row = layers.get(q.layerName) ?? { total: 0, count: 0 };
      row.total += q.level;
      row.count++;
      layers.set(q.layerName, row);
    }
    const dimensions = Object.fromEntries(Array.from(layers, ([name, row]) => {
      const points = row.total * 20 / row.count;
      return [name, { score: Math.round(points * 10) / 10, level: selfReportedLevel(points), questions: row.count }];
    }));
    return { agentId: req.agentId || 'unknown', composite: result.percentage,
      level: 'preliminaryLevel' in result ? result.preliminaryLevel : result.overallLevel,
      dimensions, timestamp: new Date().toISOString(), version: '2.0.0', packageVersion: amcVersion,
      assessmentBasis: 'self_reported', label: 'self-reported', evidenceVerified: false };
  }
  // Compatibility with the first hosted survey's abbreviated question IDs.
  const dimScores: Record<string, { total: number; count: number }> = {};
  
  // Initialize dimensions
  for (const [dimId] of Object.entries(DIMENSIONS)) {
    dimScores[dimId] = { total: 0, count: 0 };
  }
  
  // Assign responses to dimensions
  for (const [qId, level] of Object.entries(responses)) {
    const clampedLevel = Math.max(0, Math.min(5, level));
    const prefix = qId.split('-')[0];
    
    for (const [dimId, dim] of Object.entries(DIMENSIONS)) {
      if (dim.questionPrefix.some(p => prefix === p)) {
        dimScores[dimId]!.total += (clampedLevel / 5) * 100;
        dimScores[dimId]!.count += 1;
        break;
      }
    }
  }
  
  const dimensions: ScoreResult['dimensions'] = {};
  let compositeTotal = 0;
  let dimCount = 0;
  
  for (const [dimId, dim] of Object.entries(DIMENSIONS)) {
    const s = dimScores[dimId]!;
    const score = s.count > 0 ? s.total / s.count : 0;
    dimensions[dim.name] = {
      score: Math.round(score * 10) / 10,
      level: selfReportedLevel(score),
      questions: s.count,
    };
    compositeTotal += score;
    dimCount += 1;
  }
  
  if (!Object.values(dimScores).some(row => row.count > 0)) throw new Error("No recognized survey questions");
  const composite = dimCount > 0 ? compositeTotal / dimCount : 0;
  
  return {
    agentId: req.agentId || 'unknown',
    composite: Math.round(composite * 10) / 10,
    level: selfReportedLevel(composite),
    dimensions,
    timestamp: new Date().toISOString(),
    version: '2.0.0',
    packageVersion: amcVersion,
    assessmentBasis: 'self_reported', label: 'self-reported',
    evidenceVerified: false,
  };
}

const POST_LIMIT_PER_MINUTE = 120;
const SHARED_PROXY_LIMIT_PER_MINUTE = 10 * POST_LIMIT_PER_MINUTE; // SR-12: everyone behind an unnamed platform proxy shares it
const clientPostLimiter = makeRateLimiter(POST_LIMIT_PER_MINUTE, 60_000);
const sharedProxyPostLimiter = makeRateLimiter(SHARED_PROXY_LIMIT_PER_MINUTE, 60_000);
const PLATFORM_PROXY_ENV = ['VERCEL', 'RAILWAY_ENVIRONMENT', 'FLY_APP_NAME'];
// SR-13: bucket keys carry these fixed route ids, never the raw path, so varying the path mints no bucket.
const POST_ROUTE_IDS = new Map([
  ['/api/industry-packs/checkout', 'checkout'],
  ['/api/industry-packs/license/issue', 'license/issue'],
  ['/api/industry-packs/license/verify', 'license/verify'],
  ['/api/quickscore', 'quickscore'],
]);
let sharedBucketLogged = false;

/** The client address the platform vouches for (see the top of this file), or null: then the socket address counts. */
function platformClientIp(req: http.IncomingMessage): string | null {
  const header = process.env.AMC_API_TRUSTED_CLIENT_IP_HEADER?.trim().toLowerCase();
  const hops = Number(process.env.AMC_API_TRUSTED_PROXY_HOPS ?? 0);
  const value = header ? req.headers[header] : Number.isInteger(hops) && hops > 0 ? forwardedClientIp(req, hops) : null;
  const ip = (typeof value === 'string' ? value : null)?.trim() ?? '';
  return isIP(ip) !== 0 ? ip : null;
}

/** Whether a POST is within its route's limit: per client, or in one shared bucket behind an unnamed platform proxy. */
function postAllowed(req: http.IncomingMessage, path: string): boolean {
  const route = POST_ROUTE_IDS.get(path) ?? 'other';
  const named = Boolean(process.env.AMC_API_TRUSTED_CLIENT_IP_HEADER?.trim()) || Number(process.env.AMC_API_TRUSTED_PROXY_HOPS ?? 0) > 0;
  if (!named && PLATFORM_PROXY_ENV.some((name) => process.env[name])) {
    if (!sharedBucketLogged) console.warn('hosted API: per-client POST rate limiting is unavailable: behind the platform proxy every client shares one bucket '
      + `per route (${SHARED_PROXY_LIMIT_PER_MINUTE} a minute). Set AMC_API_TRUSTED_CLIENT_IP_HEADER or AMC_API_TRUSTED_PROXY_HOPS.`);
    sharedBucketLogged = true;
    return sharedProxyPostLimiter(`${route} proxy`);
  }
  return clientPostLimiter(`${route} ${platformClientIp(req) ?? req.socket.remoteAddress ?? 'unknown'}`);
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload, null, 2));
}

async function readRawBody(req: http.IncomingMessage, maxBytes = 1_048_576): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody<T>(req: http.IncomingMessage, maxBytes = 1_048_576): Promise<T> {
  const raw = (await readRawBody(req, maxBytes)).toString('utf8').trim();
  return (raw ? JSON.parse(raw) : {}) as T;
}

function hasAdminToken(req: http.IncomingMessage): boolean {
  const expected = process.env.AMC_INDUSTRY_PACKS_ADMIN_TOKEN;
  if (!expected) {
    return false;
  }
  const bearer = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice('Bearer '.length)
    : null;
  const header = req.headers['x-amc-admin-token'];
  const provided = bearer ?? (Array.isArray(header) ? header[0] : header);
  return secretEquals(provided, expected);
}

const WEBHOOK_TOLERANCE_SECONDS = 300;

/**
 * Stripe's documented scheme: `Stripe-Signature: t=<unix>,v1=<hex>`, where v1 is HMAC-SHA256 with the endpoint secret over
 * `<t>.<raw body bytes>`, and t must be within five minutes of this server's clock. Any v1 entry may match (secret rolls).
 */
function verifyStripeSignature(raw: Buffer, header: string | undefined, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  const parts = (header ?? '').split(',').map(part => part.trim().split('='));
  const t = parts.find(([key]) => key === 't')?.[1] ?? '';
  const signatures = parts.filter(([key, value]) => key === 'v1' && /^[0-9a-f]{64}$/.test(value ?? '')).map(([, value]) => value as string);
  if (!/^\d+$/.test(t) || Math.abs(nowSeconds - Number(t)) > WEBHOOK_TOLERANCE_SECONDS || signatures.length === 0) return false;
  const expected = createHmac('sha256', secret).update(Buffer.concat([Buffer.from(`${t}.`, 'utf8'), raw])).digest();
  return signatures.reduce((matched, signature) => timingSafeEqual(Buffer.from(signature, 'hex'), expected) || matched, false);
}

// ponytail: per-instance memory, so a redelivery to another serverless instance logs the record again; the fulfilment
// reader dedupes by eventId. A shared store replaces this when fulfilment is automated.
const recordedWebhookEvents = new Set<string>();

interface PaymentEvent {
  id?: unknown;
  type?: unknown;
  data?: { object?: { payment_status?: unknown; customer?: unknown; subscription?: unknown; client_reference_id?: unknown } };
}

/**
 * Legacy licences only: Industry Packs are free, so access never needs this webhook or a licence.
 * A verified, paid checkout is recorded once per event id as a fulfilment request. The webhook never issues a licence:
 * issue stays on the admin path (POST /api/industry-packs/license/issue), and delivery to the buyer is not wired.
 */
function recordPaymentEvent(event: PaymentEvent): { received: true; eventId: string; type: string; fulfilment: string; duplicate?: true } {
  const eventId = typeof event.id === 'string' ? event.id : '';
  const type = typeof event.type === 'string' ? event.type : '';
  const session = event.data?.object ?? {};
  const paid = type === 'checkout.session.completed' && session.payment_status === 'paid';
  const result = { received: true as const, eventId, type, fulfilment: paid ? 'licence_issue_pending_admin' : 'ignored' };
  if (recordedWebhookEvents.has(eventId)) return { ...result, duplicate: true };
  recordedWebhookEvents.add(eventId);
  if (paid) {
    const text = (value: unknown) => (typeof value === 'string' ? value : null);
    console.info(JSON.stringify({ event: 'industry_packs_paid_checkout', eventId, planId: INDUSTRY_PACKS_PLAN_ID,
      customerId: text(session.customer), subscriptionId: text(session.subscription), clientReferenceId: text(session.client_reference_id) }));
  }
  return result;
}

let compiledModuleCount: number | null | undefined;
function moduleInventory(): number | null {
  if (compiledModuleCount !== undefined) return compiledModuleCount;
  const walk = (directory: string): number => readdirSync(directory, { withFileTypes: true })
    .reduce((count, entry) => count + (entry.isDirectory()
      ? walk(resolve(directory, entry.name))
      : entry.isFile() && entry.name.endsWith('.js') ? 1 : 0), 0);
  try {
    // Both api/index.ts and the production dist bundle resolve this to dist/.
    compiledModuleCount = walk(fileURLToPath(new URL('../dist/', import.meta.url)));
  } catch {
    compiledModuleCount = null;
  }
  return compiledModuleCount;
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse) {
  // Routing uses only the path/query; an untrusted Host must not crash the service.
  let parsedUrl: URL;
  try { parsedUrl = new URL(req.url || '/', 'http://localhost'); }
  catch { sendJson(res, 400, { error: 'Invalid request URL' }); return; }
  const path = parsedUrl.pathname || '/';
  const method = req.method || 'GET';
  
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-AMC-Admin-Token');
  // LIVE-RUNTIME-07: HSTS only on a TLS socket here; behind the platform proxy it is the platform's setting.
  applySecurityHeaders(res, { trustedHttps: (req.socket as { encrypted?: boolean }).encrypted === true, noStore: true });
  
  if (method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  // SR-7: the webhook's gate is its signature, so a flood elsewhere never starves it; each other route has its own bucket.
  if (method === 'POST' && path !== '/api/industry-packs/webhook' && !postAllowed(req, path)) {
    sendJson(res, 429, { error: 'rate limited' });
    return;
  }
  
  // Routes
  if (path === '/api/health' && method === 'GET') {
    sendJson(res, 200, {
      status: 'ok',
      version: amcVersion,
      questions: questionBank.length,
      modules: moduleInventory(),
      moduleInventoryBasis: 'compiled_js_files',
      assurancePacks: listAssurancePacks().length,
      sectorPacks: listIndustryPacks().length,
      inventoryBasis: 'registered_catalogs_and_installed_files',
      industryPacksPlan: INDUSTRY_PACKS_FREE_PLAN_ID,
      industryPacksPriceUsdMonthly: INDUSTRY_PACKS_MONTHLY_PRICE_USD,
    });
    return;
  }

  if (path === '/api/industry-packs/access' && method === 'GET') {
    sendJson(res, 200, hostedIndustryPackAccess());
    return;
  }

  if (path === '/api/industry-packs/checkout' && method === 'POST') {
    // Industry Packs are free: there is no checkout, and the route answers so for clients that still call it.
    sendJson(res, 200, hostedIndustryPackAccess());
    return;
  }

  if (path === '/api/industry-packs/license/issue' && method === 'POST') {
    if (!hasAdminToken(req)) {
      sendJson(res, 401, { error: 'admin token required' });
      return;
    }
    try {
      const data = await readJsonBody<LicenseIssueRequest>(req);
      const licenseKey = createIndustryPackLicenseKey({
        customerId: data.customerId,
        subscriptionId: data.subscriptionId,
        email: data.email,
        status: data.status ?? 'active',
        expiresAt: data.expiresAt ?? null,
      });
      sendJson(res, 200, {
        planId: INDUSTRY_PACKS_PLAN_ID,
        licenseKey,
        activationCommand: 'amc domain pack activate --key <license-key>',
      });
    } catch (e) {
      // LIVE-RUNTIME-16: a fixed answer; the reason (it can quote a key parse failure) goes to the server log only.
      console.error(`industry packs: licence issue failed: ${e instanceof Error ? e.message : String(e)}`);
      sendJson(res, 503, {
        error: 'licence issuing is not configured',
        requiredEnv: ['AMC_INDUSTRY_PACKS_LICENSE_PRIVATE_KEY', 'AMC_INDUSTRY_PACKS_ADMIN_TOKEN'],
      });
    }
    return;
  }

  if (path === '/api/industry-packs/webhook' && method === 'POST') {
    const secret = process.env.AMC_INDUSTRY_PACKS_WEBHOOK_SECRET;
    if (!secret) {
      sendJson(res, 503, { error: 'payment webhook is not configured in this deployment' });
      return;
    }
    let raw: Buffer;
    try {
      raw = await readRawBody(req);
    } catch {
      sendJson(res, 413, { error: 'payload too large' });
      return;
    }
    const header = req.headers['stripe-signature'];
    if (!verifyStripeSignature(raw, Array.isArray(header) ? header[0] : header, secret)) {
      sendJson(res, 400, { error: 'invalid or stale Stripe-Signature' });
      return;
    }
    let event: PaymentEvent;
    try {
      event = JSON.parse(raw.toString('utf8')) as PaymentEvent;
    } catch {
      sendJson(res, 400, { error: 'Invalid JSON body' });
      return;
    }
    if (!event || typeof event.id !== 'string' || !event.id) {
      sendJson(res, 400, { error: 'event id is required' });
      return;
    }
    sendJson(res, 200, recordPaymentEvent(event));
    return;
  }

  if (path === '/api/industry-packs/license/verify' && method === 'POST') {
    try {
      const data = await readJsonBody<LicenseVerifyRequest>(req);
      if (!data.licenseKey) {
        sendJson(res, 400, { valid: false, reason: 'licenseKey is required' });
        return;
      }
      const verification = verifyIndustryPackLicenseKey(data.licenseKey);
      sendJson(res, verification.valid ? 200 : 422, {
        valid: verification.valid,
        reason: verification.reason,
        license: verification.payload,
      });
    } catch {
      sendJson(res, 400, { valid: false, reason: 'Invalid JSON body' });
    }
    return;
  }
  
  if (path === '/api/quickscore' && method === 'POST') {
    try {
      const data = await readJsonBody<QuickScoreRequest>(req);
      if (!data || typeof data !== 'object' || Array.isArray(data)
          || (data.mode !== undefined && data.mode !== 'full' && data.mode !== 'rapid')
          || (data.agentId !== undefined && typeof data.agentId !== 'string')
          || (data.responses !== undefined && (typeof data.responses !== 'object'
            || data.responses === null || Array.isArray(data.responses)
            || Object.values(data.responses).some(value => typeof value !== 'number' || !Number.isFinite(value))))) {
        sendJson(res, 400, { error: 'responses must be an object of finite numbers' });
        return;
      }
      sendJson(res, 200, computeQuickScore(data));
    } catch (e) {
      sendJson(res, e instanceof Error && e.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400,
        { error: 'Use valid question IDs and integer answers from 0 to 5.', usage: 'POST { "mode": "rapid", "responses": { "AMC-1.1": 3 } }' });
    }
    return;
  }
  
  if (path?.startsWith('/api/badge/') && method === 'GET') {
    sendJson(res, 404, { error: 'No published evidence-backed score is available for this agent.' });
    return;
  }
  
  if (path === '/' || path === '/api') {
    sendJson(res, 200, {
      name: 'Agent Maturity Compass API',
      version: amcVersion,
      endpoints: {
        'GET /api/health': 'Health check',
        'GET /api/industry-packs/access': 'Industry Packs access: free, with no licence, checkout or payment',
        'POST /api/industry-packs/checkout': 'Industry Packs are free: returns the free access record (no checkout)',
        'POST /api/industry-packs/license/verify': 'Legacy licences: verify an Industry Packs license key against this server\'s issuing key (none is needed for access)',
        'POST /api/industry-packs/license/issue': 'Legacy licences, admin only: issue a signed Industry Packs license key (none is needed for access)',
        'POST /api/industry-packs/webhook': 'Legacy licences: payment provider webhook (Stripe-Signature); records a paid checkout for admin issue',
        'POST /api/quickscore': 'Quick self-assessment score',
      },
      docs: 'https://agentmaturity.co/',
      github: 'https://github.com/AgentMaturity/AgentMaturityCompass',
    });
    return;
  }
  
  sendJson(res, 404, { error: 'Not found' });
}

const currentFile = fileURLToPath(import.meta.url);
let invokedFile = "";
try {
  if (process.argv[1]) invokedFile = realpathSync(resolve(process.argv[1]));
} catch {
  // Embedders may supply an argv entry that is not a local file.
}

/** The hosted API server, with keep-alive above a platform proxy's idle timeout (LIVE-RUNTIME-12). */
function createApiServer(): http.Server {
  const server = http.createServer(handleRequest);
  applyServerTimeouts(server, { requestTimeout: 120_000 });
  return server;
}

/** Stop accepting new requests while allowing handlers already in flight to finish. */
export function drainApiServer(server: http.Server): Promise<void> {
  return new Promise((done, fail) => {
    server.close(error => error ? fail(error) : done());
    server.closeIdleConnections();
  });
}

if (invokedFile === currentFile) {
  const server = createApiServer();
  const stop = () => { void drainApiServer(server).catch(() => { process.exitCode = 1; }); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  server.listen(PORT, () => {
    const address = server.address();
    const actualPort = address && typeof address === 'object' ? address.port : PORT;
    console.log(`🧭 AMC API running on http://localhost:${actualPort}`);
    console.log(`   Health:     GET  http://localhost:${actualPort}/api/health`);
    console.log(`   QuickScore: POST http://localhost:${actualPort}/api/quickscore`);

  });
}

export default handleRequest;
export { handleRequest, computeQuickScore, createApiServer };
