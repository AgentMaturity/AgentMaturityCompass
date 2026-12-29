import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Browser, BrowserContext, BrowserContextOptions, Page } from "@playwright/test";
import { expect, test } from "vitest";
import { serveConsolePath } from "../../../src/console/consoleServer.js";
import { ChatStandIn } from "./chatStandIn.js";

/**
 * A small server that stands in for Studio while a page of the new look is tested: the real files of the console, and
 * answers in the exact form of the real routes. The address and the sign-in live here only, so that the same tests can
 * run against the real server later.
 */
export interface Answers {
  /** Who is signed in. null: nobody. */
  me: { userId: string; username: string; roles: string[]; thisComputer?: boolean; account?: boolean; folder?: string } | null;
  /** Keep the real browser connection open when testing connection limits. */
  liveStops?: boolean;
  /** How many approvals wait for this person. */
  waiting: number;
  /** Answers one request in place of the stand-in. Return false to leave it alone. "gone" gives no answer at all. */
  instead?: (path: string, method: string) => { status: number; body: unknown } | "gone" | false;
  /** The chats, the AIs and their keys. Without a word about it: no chat, and no AI is connected. */
  chat: ChatStandIn;
  /** Files that only a test has: a page made for it, or its script. */
  files?: Record<string, { type: string; text: string }>;
}
export const OWNER = { userId: "owner", username: "owner", roles: ["OWNER"] };
/** Milliseconds for one browser test. One needs 2 to 10 seconds, but several agents share the machine that runs them. */
export const BUSY_MAC = 120_000;

/**
 * One test without a browser, for a file whose other tests need one. Without it the file fails a normal run ("No test
 * suite found"), and a skipped test would stop a release.
 */
export function pageIsThere(page: string, script = page): void {
  test(`the page ${page} is there and loads its own script`, () => {
    const file = readFileSync(`src/console/pages/${page}.html`, "utf8");
    expect(file).toContain(`data-look="new" data-page="${page}"`);
    expect(file).toContain(`src="./assets/${script}.js`);
  });
}

/** Whether AMC keeps settings for this person, as browserPerson in src/you/aboutYouPerson.ts decides it. */
const hasAccount = ({ me }: Answers): boolean => me !== null && !["this-computer", "local-demo", "bootstrap-admin"].includes(me.userId);

function answer(path: string, url: URL, answers: Answers, method: string | undefined): { status: number; body: unknown } | undefined {
  if (path === "/api/v1/runtime/kill-switch") return { status: 200, body: { ok: true, data: { active: false, kills: [], unverifiable: 0 } } };
  if (path === "/api/v1/fleet/freeze/status") return { status: 200, body: { ok: true, data: { active: false, incidentIds: [], incidents: [] } } };
  if (path === "/healthz") return { status: 200, body: { ok: true } };
  if (path === "/auth/me") {
    return answers.me
      ? { status: 200, body: { ...answers.me, ...(hasAccount(answers) && { settings: answers.chat.settings.forPages() }),
        nativeCsrfToken: "stand-in", issuedTs: 0, expiresTs: Number.MAX_SAFE_INTEGER } }
      : { status: 401, body: { error: "missing or invalid token" } };
  }
  if (path === "/auth/here" && method === "POST") return answers.me ? { status: 200, body: { ok: true } }
    : { status: 401, body: { code: "SIGN_IN_ENDED", error: "This sign-in has ended. Sign in again." } };
  if (method === "GET" && answers.me) {
    const { userId, username, roles } = answers.me;
    if (path === "/api/v1/approvals/standing/earlier") {
      const ideas = roles.includes("OWNER") ? { shown: [], others: 0, unread: 0 } : null;
      const data = url.searchParams.has("approvalRequestId") ? { line: null } : { ideas, answers: [], partly: false };
      return { status: 200, body: { ok: true, data } };
    }
    if (path === "/leases") return { status: 200, body: { leases: [], asOf: Date.now(), complete: false, message: "AMC cannot list every older pass." } };
    if (path === "/users") return { status: 200, body: { users: hasAccount(answers) ? [{ userId, username, roles, status: "ACTIVE", createdTs: 1 }] : [] } };
    if (path === "/ops/backup/status") return { status: 200, body: { lastBackupTs: null, backupAgeDays: null, warning: true, warningThresholdDays: 7, backupEventHash: null } };
    const data = answers.chat.settings.read(path, answers.chat.keys.saved);
    if (data !== undefined) return { status: 200, body: { ok: true, data } };
  }
  if (path === "/auth/logout") return { status: 200, body: { ok: true } };
  if (path === "/api/v1/folders/here") return { status: 200, body: { ok: true, data: { state: "trusted", asks: false, blocks: false, items: [], complete: true, digest: "0".repeat(64), words: null } } };
  if (path === "/api/v1/a4/projects") return { status: 200, body: { ok: true, data: { projects: [] } } };
  if (path === "/api/v1/a4/inbox") return { status: 200, body: { ok: true, data: { items: [] } } };
  if (path === "/api/v1/console/waiting") {
    if (!answers.me) return { status: 401, body: { error: "missing or invalid token" } };
    const items = Array.from({ length: answers.waiting }, (_, at) => ({ id: `ask-${at}`, kind: "call", you: "decide", stopped: null }));
    return { status: 200, body: { ok: true, data: { person: { userId: answers.me.userId, username: answers.me.username }, sources: { approvals: "ok" }, truncated: false, items } } };
  }
  if (path === "/approvals/requests") {
    const own = url.searchParams.get("agentId") === "default" ? answers.waiting : 0;
    return { status: 200, body: { requests: Array.from({ length: own }, (_, at) => ({ id: `ask-${at}`, status: "PENDING" })), integrity: { valid: true } } };
  }
  return undefined;
}

async function reply(request: IncomingMessage, response: ServerResponse, answers: Answers): Promise<void> {
  const url = new URL(request.url ?? "/", "http://stand-in");
  // One host can serve several workspaces under /w/<name>/ (multiWorkspaceHostMode.test.ts).
  const path = url.pathname.replace(/^\/w\/[^/]+(?=\/)/, "");
  if (path === "/events/org") {
    if (answers.liveStops) response.writeHead(200, { "content-type": "text/event-stream" }).write(": connected\n\n");
    else response.writeHead(204).end();
    return;
  }
  const file = answers.files?.[path];
  if (file) { response.writeHead(200, { "content-type": file.type }).end(file.text); return; }
  const instead = answers.instead?.(path, request.method ?? "GET") ?? false;
  if (instead === "gone") { request.socket.destroy(); return; }
  if (!instead && answers.me && /^\/api\/v1\/settings(?:\/|$)/.test(path)) { await answers.chat.settings.answer(request, response, path, url, hasAccount(answers)); return; }
  if (!instead && answers.me && path === "/api/v1/policy/settings") { await answers.chat.settings.answerShared(request, response, answers.me.roles); return; }
  if (!instead && await answers.chat.answers(request, response, path, url)) return;
  const given = instead || answer(path, url, answers, request.method);
  if (given) {
    response.writeHead(given.status, { "content-type": "application/json" }).end(JSON.stringify(given.body));
    return;
  }
  if (!serveConsolePath(path, response)) response.writeHead(404, { "content-type": "application/json" }).end('{"error":"not found"}');
}

export interface Look {
  readonly page: Page;
  readonly context: BrowserContext;
  /** The address before "/chat". */
  readonly console: string;
  readonly answers: Answers;
  /** What the browser complained about: errors of scripts, files that did not come, words in the console. */
  readonly trouble: string[];
}

export async function startStandIn(answers: Answers): Promise<{ base: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => { void reply(request, response, answers); });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); })
  };
}

/** The engine of Safari in place of Chromium. In Safari Tab reaches fields only, and Option with Tab everything. */
export const SAFARI = process.env.AMC_SOURCE_WEBKIT === "1";
export const TAB = SAFARI ? "Alt+Tab" : "Tab";

export async function startBrowser(): Promise<Browser> {
  const { chromium, webkit } = await import("@playwright/test");
  return (SAFARI ? webkit : chromium).launch({ headless: true, executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE });
}

/** Leaves a picture for a person to look at, when AMC_LOOK_PICTURES names a folder. */
export async function picture(page: Page, name: string): Promise<void> {
  const folder = process.env.AMC_LOOK_PICTURES;
  if (folder) await page.screenshot({ path: join(folder, `${name}.png`) });
}

export type Window = Omit<Look, "answers" | "console">;
/** One page in a window of its own, on the server at `base`: the stand-in, or a real Studio. It reaches nothing else. */
export async function withWindow(browser: Browser, base: string, run: (window: Window) => Promise<void>, options: BrowserContextOptions = {}): Promise<void> {
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 }, colorScheme: "dark", ...options });
  try {
    await context.route("**/*", (route) => (new URL(route.request().url()).origin === base ? route.continue() : route.abort()));
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const trouble: string[] = [];
    page.on("pageerror", (error) => trouble.push(`error: ${error.message}`));
    page.on("console", (message) => {
      const known = message.text().includes("blocked by Playwright"); // no page here keeps AMC in the browser, and Playwright says so
      if (["error", "warning"].includes(message.type()) && !known) trouble.push(`${message.type()}: ${message.text()}`);
    });
    page.on("response", (response) => { if (response.status() >= 400) trouble.push(`${response.status()} ${new URL(response.url()).pathname}`); });
    page.on("requestfailed", (request) => {
      const { pathname } = new URL(request.url());
      // The page hangs up when the answer is complete, and the stand-in has no stream for the whole workspace.
      if (!/\/(?:live|events\/org)$/.test(pathname)) trouble.push(`no answer: ${pathname}`);
    });
    await run({ page, context, trouble });
  } finally {
    await context.close();
  }
}

/** One page on a stand-in of its own. `run` opens an address itself. */
export async function withLook(browser: Browser, run: (look: Look) => Promise<void>, options: BrowserContextOptions = {}, first: Partial<Answers> = {}): Promise<void> {
  const answers: Answers = { me: OWNER, waiting: 0, chat: new ChatStandIn({ about: { used: [], ask: null }, skills: [] }), ...first };
  const server = await startStandIn(answers);
  try {
    await withWindow(browser, server.base, (window) => run({ ...window, console: `${server.base}/console`, answers }), options);
  } finally {
    await server.close();
  }
}
