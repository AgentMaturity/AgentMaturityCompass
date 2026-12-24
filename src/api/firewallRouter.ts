import { resolve } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { KeyProviderError } from "../keys/provider.js";
import { apiError, apiSuccess, bodyJson, isRequestBodyError, queryParam } from "./apiHelpers.js";
import {
  evaluateRuntimeFirewall,
  exportRuntimeFirewallDecisions,
  listRuntimeFirewallDecisions,
  migrateRuntimeFirewallPolicySignature,
  runtimeFirewallStatus,
  writeRuntimeFirewallPolicy,
  type RuntimeFirewallDirection,
  type RuntimeFirewallMode
} from "../runtime/firewall.js";
import { tryFirewallExamples } from "../runtime/firewallExamples.js";

const firewallEnableBodySchema = z.object({
  mode: z.enum(["observe", "warn", "block"]).optional(),
  enabled: z.boolean().optional(),
  failClosedOnMissingPolicy: z.boolean().optional()
}).strict();

const firewallMigrationBodySchema = z.object({
  approveLegacyArtifactKind: z.literal(true)
}).strict();

/** AMC judges its own examples and records nothing: with the signed levels, or with those on the screen of an owner who has not saved them. */
const examplesBodySchema = z.strictObject({
  examples: z.literal(true),
  thresholds: z.strictObject({ warnAt: z.number().min(0).max(100), blockAt: z.number().min(0).max(100) })
    .refine(({ warnAt, blockAt }) => warnAt <= blockAt, "The first number must not be higher than the second.").optional(),
  rules: z.strictObject({ promptInjection: z.boolean(), secretExposure: z.boolean(), destructiveAction: z.boolean(), piiLeakage: z.boolean(), payloadAnomaly: z.boolean() }).partial().optional()
});

function firewallErrorStatus(error: unknown): number {
  if (error instanceof KeyProviderError) return error.status;
  if (error && typeof error === "object" && "code" in error) {
    if (error.code === "AUTHORIZATION") return 403;
    if (error.code === "PUBLICATION") return 409;
  }
  if (isRequestBodyError(error)) return error.statusCode;
  if (error instanceof z.ZodError) return 400;
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (message.includes("busy")) return 423;
  if (message.includes("integrity") || message.includes("invalid") || message.includes("legacy") || message.includes("checkpoint") || message.includes("journal")) return 409;
  return 400;
}

function parseMode(mode: unknown): RuntimeFirewallMode {
  if (mode === "observe" || mode === "warn" || mode === "block") {
    return mode;
  }
  throw new Error("mode must be observe, warn, or block");
}

function parseDirection(direction: unknown): RuntimeFirewallDirection {
  if (direction === "request" || direction === "response") {
    return direction;
  }
  throw new Error("direction must be request or response");
}

function parseFormat(format: unknown): "json" | "jsonl" | "splunk" {
  if (format === "json" || format === "jsonl" || format === "splunk") {
    return format;
  }
  throw new Error("format must be json, jsonl, or splunk");
}

function numericLimit(value: unknown, fallback: number): number {
  const parsed = Number.parseInt(String(value ?? fallback), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function exportPath(workspace: string, requested: unknown, format: "json" | "jsonl" | "splunk"): string {
  const root = resolve(workspace);
  const ext = format === "json" ? "json" : "jsonl";
  const raw = typeof requested === "string" && requested.trim().length > 0
    ? requested.trim()
    : `.amc/firewall/runtime-firewall.${ext}`;
  const out = resolve(root, raw);
  if (out !== root && !out.startsWith(`${root}/`)) {
    throw new Error("export path must stay inside the workspace");
  }
  return out;
}

export async function handleFirewallRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  revalidateAuthority?: () => boolean,
  roles: ReadonlySet<string> = new Set()
): Promise<boolean> {
  if (!pathname.startsWith("/api/v1/firewall")) return false;
  const currentActor = () => {
    if (revalidateAuthority?.() !== false) return true;
    if (!res.headersSent) apiError(res, 403, "Current control mutation authority refused.");
    return false;
  };

  if (pathname === "/api/v1/firewall/status" && method === "GET") {
    apiSuccess(res, runtimeFirewallStatus(workspace));
    return true;
  }

  if (pathname === "/api/v1/firewall/enable" && method === "POST") {
    try {
      if (!currentActor()) return true;
      const body = firewallEnableBodySchema.parse(await bodyJson<unknown>(req));
      if (!currentActor()) return true;
      const input = {
        workspace,
        mode: parseMode(body.mode ?? "warn"),
        enabled: body.enabled ?? true,
        failClosedOnMissingPolicy: body.failClosedOnMissingPolicy ?? true
      };
      let out: ReturnType<typeof writeRuntimeFirewallPolicy>;
      if (revalidateAuthority === undefined) out = writeRuntimeFirewallPolicy(input);
      else {
        const policy = await import("../runtime/firewallPolicyAsync.js");
        if (!currentActor()) return true;
        out = await policy.writeRuntimeFirewallPolicyForHandler(input, revalidateAuthority);
      }
      if (res.headersSent) return true;
      apiSuccess(res, out, 201);
    } catch (err) {
      if (res.headersSent) return true;
      apiError(res, firewallErrorStatus(err), err instanceof Error ? err.message : "could not enable Runtime Firewall");
    }
    return true;
  }

  if (pathname === "/api/v1/firewall/migrate-signature" && method === "POST") {
    try {
      if (!currentActor()) return true;
      const body = firewallMigrationBodySchema.parse(await bodyJson<unknown>(req));
      if (!currentActor()) return true;
      const input = {
        workspace,
        approveLegacyArtifactKind: body.approveLegacyArtifactKind
      };
      let out: ReturnType<typeof migrateRuntimeFirewallPolicySignature>;
      if (revalidateAuthority === undefined) out = migrateRuntimeFirewallPolicySignature(input);
      else {
        const policy = await import("../runtime/firewallPolicyAsync.js");
        if (!currentActor()) return true;
        out = await policy.migrateRuntimeFirewallPolicyForHandler(input, revalidateAuthority);
      }
      if (res.headersSent) return true;
      apiSuccess(res, out, 201);
    } catch (err) {
      if (res.headersSent) return true;
      apiError(res, firewallErrorStatus(err), err instanceof Error ? err.message : "could not migrate Runtime Firewall policy");
    }
    return true;
  }

  if (pathname === "/api/v1/firewall/check" && method === "POST") {
    try {
      const body = await bodyJson<{
        text?: string;
        content?: string;
        direction?: RuntimeFirewallDirection;
        agentId?: string;
        provider?: string;
        model?: string;
        route?: string;
        method?: string;
        runId?: string;
        episodeId?: string;
        lifecycleRunId?: string;
        bridgeRequestId?: string;
        requirePolicy?: boolean;
        record?: boolean;
        examples?: true;
      }>(req);
      if (body.examples === true) {
        const levels = examplesBodySchema.safeParse(body);
        if (levels.success && (levels.data.thresholds ?? levels.data.rules) !== undefined && !roles.has("OWNER")) apiError(res, 403, "Only an owner tries other levels.");
        else if (levels.success) apiSuccess(res, tryFirewallExamples(workspace, { ...(levels.data.thresholds ? { thresholds: levels.data.thresholds } : {}), ...(levels.data.rules ? { rules: levels.data.rules } : {}) }));
        else apiError(res, 400, levels.error.issues[0]?.message ?? "These levels cannot be tried.");
        return true;
      }
      const content = typeof body.content === "string" ? body.content : typeof body.text === "string" ? body.text : "";
      if (!content.trim()) {
        apiError(res, 400, "content or text is required");
        return true;
      }
      const decision = evaluateRuntimeFirewall({
        workspace,
        content,
        direction: parseDirection(body.direction ?? "request"),
        source: "api",
        agentId: body.agentId,
        provider: body.provider,
        model: body.model,
        route: body.route,
        method: body.method,
        runId: body.runId,
        episodeId: body.episodeId,
        lifecycleRunId: body.lifecycleRunId,
        bridgeRequestId: body.bridgeRequestId,
        requirePolicy: body.requirePolicy,
        record: body.record
      });
      apiSuccess(res, decision, 201);
    } catch (err) {
      apiError(res, 400, err instanceof Error ? err.message : "could not evaluate Runtime Firewall");
    }
    return true;
  }

  if (pathname === "/api/v1/firewall/events" && method === "GET") {
    try {
      const limit = numericLimit(queryParam(req.url ?? "", "limit"), 25);
      const redacted = queryParam(req.url ?? "", "redacted") !== "false";
      const events = listRuntimeFirewallDecisions({ workspace, limit, redacted });
      apiSuccess(res, { events, total: events.length });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : "could not list Runtime Firewall decisions");
    }
    return true;
  }

  if (pathname === "/api/v1/firewall/export" && method === "POST") {
    try {
      const body = await bodyJson<{
        outputPath?: string;
        format?: "json" | "jsonl" | "splunk";
        redacted?: boolean;
        limit?: number;
      }>(req);
      const format = parseFormat(body.format ?? "jsonl");
      const out = exportRuntimeFirewallDecisions({
        workspace,
        outputPath: exportPath(workspace, body.outputPath, format),
        format,
        redacted: body.redacted ?? true,
        limit: numericLimit(body.limit, 100)
      });
      apiSuccess(res, out, 201);
    } catch (err) {
      apiError(res, 400, err instanceof Error ? err.message : "could not export Runtime Firewall decisions");
    }
    return true;
  }

  apiError(res, 404, `Firewall route not found: ${method} ${pathname}`);
  return true;
}
