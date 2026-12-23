import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { extname, join, resolve } from "node:path";
import { handleApiRoute } from "../api/index.js";
import { resolveAgentId } from "../fleet/paths.js";
import { pathExists, readUtf8 } from "../utils/fs.js";
import { isWithin } from "../utils/pathSafety.js";
import { agentDashboardDir } from "./build.js";

export interface ServeDashboardInput {
  workspace: string;
  agentId?: string;
  port: number;
  outDir?: string;
}

export interface DashboardServerHandle {
  agentId: string;
  rootDir: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

const EXPORT_FAILED = "AMC could not read the numbers of this dashboard. Run 'amc dashboard build', then try again.";

function contentType(file: string): string {
  const ext = extname(file).toLowerCase();
  if (ext === ".html") {
    return "text/html; charset=utf-8";
  }
  if (ext === ".js") {
    return "text/javascript; charset=utf-8";
  }
  if (ext === ".css") {
    return "text/css; charset=utf-8";
  }
  if (ext === ".json") {
    return "application/json; charset=utf-8";
  }
  if (ext === ".svg") {
    return "image/svg+xml";
  }
  if (ext === ".md") {
    return "text/markdown; charset=utf-8";
  }
  if (ext === ".pdf") {
    return "application/pdf";
  }
  return "application/octet-stream";
}

function buildMarkdown(data: any): string {
  const overall = data.overall?.toFixed(2) ?? "N/A";
  const overallTrust = data.latestRun?.trustLabel ?? "N/A";
  const topGaps = (data.evidenceGaps || []).slice(0, 5).map((gap: any) => `- ${gap.questionId}: ${gap.reason}`).join("\n");
  const layerRows = (data.latestRun?.layerScores || []).map((row: any) => `- ${row.layerName}: ${row.avgFinalLevel?.toFixed(2)}`).join("\n");
  const assuranceRows = (data.assurance || []).map((pack: any) => `- ${pack.packId}: ${pack.score0to100.toFixed(2)}/100 (pass ${pack.passCount} / fail ${pack.failCount})`).join("\n");

  return [
    "# AMC Dashboard Export",
    `Generated: ${new Date(data.generatedTs || Date.now()).toISOString()}`,
    `Agent: ${data.agentId}`,
    `Overall Score: ${overall}`,
    `Trust: ${overallTrust}`,
    "",
    "## Layer Breakdown",
    layerRows || "- N/A",
    "",
    "## Top Evidence Gaps",
    topGaps || "- none",
    "",
    "## Assurance Packs",
    assuranceRows || "- none",
    "",
    "## Trends",
    `Recent run count: ${(data.trends || []).length}`,
  ].join("\n");
}

function buildPdfHtml(data: any): string {
  return `<!doctype html><html><head><meta charset=\"utf-8\"><title>AMC Dashboard Export</title><style>body{font-family:Arial,sans-serif;padding:24px}h1{font-size:24px} .bad{color:#b00}.good{color:#090}</style></head><body onload=\"window.print()\"><h1>AMC Dashboard Export</h1><pre>${buildMarkdown(data).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</pre></body></html>`;
}

/**
 * The regular file under `root` that a request pathname names, or null. Real paths are compared by whole segments, so a
 * folder, a sibling folder whose name shares a prefix, and a link that leaves the folder are all refused. `path` is the
 * checked real file to read; `name` is the requested name, which sets the content type.
 */
export function resolveDashboardFile(root: string, pathname: string): { path: string; name: string } | null {
  try {
    let candidate = resolve(root, pathname.replace(/^\/+/, "") || "index.html");
    if (!pathExists(candidate) && !extname(candidate)) {
      candidate = `${candidate}.html`;
    }
    const realFile = realpathSync.native(candidate);
    return isWithin(realpathSync.native(root), realFile) && statSync(realFile).isFile() ? { path: realFile, name: candidate } : null;
  } catch {
    return null;
  }
}

const DASHBOARD_CAPABILITY_COOKIE = "amc_dashboard_cap";

function requestCookie(req: IncomingMessage, name: string): string | null {
  const cookie = req.headers.cookie;
  if (!cookie) return null;
  for (const segment of cookie.split(";")) {
    const separator = segment.indexOf("=");
    if (separator < 0) continue;
    if (segment.slice(0, separator).trim() === name) return segment.slice(separator + 1).trim();
  }
  return null;
}

function constantTimeTokenEqual(actual: string | null, expected: string): boolean {
  if (!actual) return false;
  const actualBytes = Buffer.from(actual, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

function allowedDashboardOrigins(server: Server): Set<string> {
  const address = server.address();
  if (!address || typeof address === "string") return new Set();
  return new Set([
    `http://127.0.0.1:${address.port}`,
    `http://localhost:${address.port}`
  ]);
}

function isAuthorizedDashboardMutation(input: {
  server: Server;
  req: IncomingMessage;
  capability: string;
}): boolean {
  const origin = input.req.headers.origin;
  return typeof origin === "string"
    && allowedDashboardOrigins(input.server).has(origin)
    && constantTimeTokenEqual(requestCookie(input.req, DASHBOARD_CAPABILITY_COOKIE), input.capability);
}

export async function serveDashboard(input: ServeDashboardInput): Promise<DashboardServerHandle> {
  const agentId = resolveAgentId(input.workspace, input.agentId);
  const rootDir = resolve(input.workspace, input.outDir ?? agentDashboardDir(input.workspace, agentId));

  if (!pathExists(join(rootDir, "index.html"))) {
    throw new Error(`Dashboard not built at ${rootDir}. Run 'amc dashboard build' first.`);
  }

  const dashboardCapability = randomBytes(32).toString("base64url");

  const server: Server = createServer(async (req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      res.statusCode = 400;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("Bad request");
      return;
    }

    if (url.pathname === "/api/v1/health" || url.pathname.startsWith("/api/v1/guardrails")) {
      res.setHeader("cache-control", "no-store");
      if (
        (req.method ?? "GET").toUpperCase() !== "GET"
        && !isAuthorizedDashboardMutation({ server, req, capability: dashboardCapability })
      ) {
        res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Dashboard mutation requires its same-origin owner capability." }));
        return;
      }
      await handleApiRoute(
        url.pathname,
        (req.method ?? "GET").toUpperCase(),
        req,
        res,
        input.workspace
      );
      return;
    }

    if (url.pathname === "/export.md") {
      try {
        const data = JSON.parse(readUtf8(`${rootDir}/data.json`));
        const md = buildMarkdown(data);
        res.statusCode = 200;
        res.setHeader("content-type", "text/markdown; charset=utf-8");
        res.setHeader("content-disposition", "attachment; filename=amc-dashboard-export.md");
        res.end(md);
        return;
      } catch {
        res.statusCode = 500;
        res.end(EXPORT_FAILED);
        return;
      }
    }

    if (url.pathname === "/export.pdf") {
      try {
        const data = JSON.parse(readUtf8(`${rootDir}/data.json`));
        const html = buildPdfHtml(data);
        res.statusCode = 200;
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.setHeader("content-disposition", "attachment; filename=amc-dashboard-export.html");
        res.end(html);
        return;
      } catch {
        res.statusCode = 500;
        res.end(EXPORT_FAILED);
        return;
      }
    }

    const file = resolveDashboardFile(rootDir, url.pathname);
    if (!file) {
      res.statusCode = 404;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("Not found");
      return;
    }
    res.statusCode = 200;
    res.setHeader("content-type", contentType(file.name));
    if (contentType(file.name).startsWith("text/html")) {
      res.setHeader(
        "set-cookie",
        `${DASHBOARD_CAPABILITY_COOKIE}=${dashboardCapability}; HttpOnly; SameSite=Strict; Path=/`
      );
      res.setHeader("cache-control", "no-store");
    }
    const stream = createReadStream(file.path);
    stream.on("error", (error: NodeJS.ErrnoException) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.removeHeader("set-cookie");
      res.writeHead(error.code === "ENOENT" ? 404 : 500, { "content-type": "text/plain; charset=utf-8" });
      res.end("Unable to read file");
    });
    stream.pipe(res);
  });

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(input.port, "127.0.0.1", () => resolvePromise());
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Dashboard server failed to resolve bound port.");
  }

  const port = address.port;

  return {
    agentId,
    rootDir,
    port,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolvePromise) => {
        server.close(() => resolvePromise());
      })
  };
}
