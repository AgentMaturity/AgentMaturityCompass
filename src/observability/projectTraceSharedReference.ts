import type { Command } from "commander";
import { z } from "zod";
import { activeUserRecord } from "../auth/authApi.js";
import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import {
  signArtifactBytesAsync,
  verifyArtifactBytesSignature,
  type ArtifactSignature,
} from "../lifecycle/artifactSignature.js";
import { readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import {
  projectTraceGrantHead,
  traceMemberRoles,
} from "../watch/projectTraceGrants.js";
import { resolveProjectedSpan } from "../watch/traceProjection.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";

const hex = z.string().regex(/^[a-f0-9]{64}$/);
const instant = z.number().int().nonnegative().safe();
const source = z.strictObject({
  projectId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  agentId: z.string().regex(/^[a-zA-Z0-9_-]{1,255}$/),
  leaseId: z.string().regex(/^[a-zA-Z0-9_-]{1,192}$/),
  eventId: z.string().min(1).max(512),
  eventHash: hex,
});
const subject = z.string().min(1).max(255);
const request = z.strictObject({
  source,
  subjectUserId: subject,
  expiresMs: instant,
});
const reference = request.extend({
  schema: z.literal("amc.shared-trace-reference/v1"),
  workspaceId: z.string().min(1),
  issuedBy: subject,
  issuedMs: instant,
  grantHead: hex,
  payloadSha256: hex,
});
const maxLifetime = 7 * 86400000;
const kind = "observability-lane";
const path = (id: string) =>
  ".amc/shared-trace-references/" + hex.parse(id) + ".json";
const unavailable = () => new Error("Shared trace reference unavailable.");
type Source = z.infer<typeof source>;

function grant(workspace: string, target: Source, subjectUserId: string) {
  const member = activeUserRecord(workspace, subjectUserId);
  if (
    !member ||
    member.userId === "local-demo" ||
    member.roles.includes("OWNER") ||
    !traceMemberRoles(member.roles)
  )
    throw unavailable();
  const head = projectTraceGrantHead(workspace, {
    subjectUserId,
    agentId: target.agentId,
    projectId: target.projectId,
  });
  if (!head) throw unavailable();
  return head;
}
function resolveExact(
  workspace: string,
  target: Source,
  payloadSha256?: string
) {
  const span = resolveProjectedSpan(workspace, target, 5000);
  if (
    !span ||
    span.eventHash !== target.eventHash ||
    (payloadSha256 && span.payloadSha256 !== payloadSha256)
  )
    throw unavailable();
  return span;
}
function current(issuedMs: number, expiresMs: number) {
  const now = Date.now();
  if (
    now < issuedMs ||
    now >= expiresMs ||
    expiresMs <= issuedMs ||
    expiresMs - issuedMs > maxLifetime
  )
    throw unavailable();
}
export async function issueSharedTraceReference(
  workspace: string,
  session: string,
  raw: unknown
) {
  const args = request.parse(raw);
  const owner = () => {
    const actor = localObservabilityPrincipal(workspace, session);
    if (!actor.roles.includes("OWNER")) throw unavailable();
    return actor.userId;
  };
  const issuedBy = owner(),
    issuedMs = Date.now(),
    workspaceId = workspaceIdFromDirectory(workspace);
  current(issuedMs, args.expiresMs);
  const grantHead = grant(workspace, args.source, args.subjectUserId);
  const { payloadSha256 } = resolveExact(workspace, args.source);
  const data = reference.parse({
    schema: "amc.shared-trace-reference/v1",
    ...args,
    workspaceId,
    issuedBy,
    issuedMs,
    grantHead,
    payloadSha256,
  });
  const bytes = Buffer.from(canonicalize(data));
  const signature = await signArtifactBytesAsync({
    workspace,
    artifactKind: kind,
    bytes,
  });
  if (
    !verifyArtifactBytesSignature({
      workspace,
      artifactKind: kind,
      bytes,
      signature,
    })
  )
    throw unavailable();
  resolveExact(workspace, args.source, payloadSha256);
  if (
    owner() !== issuedBy ||
    workspaceIdFromDirectory(workspace) !== workspaceId ||
    grant(workspace, args.source, args.subjectUserId) !== grantHead
  )
    throw unavailable();
  current(issuedMs, args.expiresMs);
  const id = sha256Hex(bytes);
  writeContained(workspace, path(id), canonicalize({ data, signature }), 0o600);
  return { id, expiresMs: args.expiresMs };
}

export function openSharedTraceReference(
  workspace: string,
  session: string,
  id: string
) {
  const actor = localObservabilityPrincipal(workspace, session);
  const bytes = readContainedOrNull(workspace, path(id), 32768);
  if (!bytes) throw unavailable();
  const envelope = parseCanonicalJson(bytes) as {
    data: unknown;
    signature: ArtifactSignature;
  };
  const data = reference.parse(envelope.data),
    payload = Buffer.from(canonicalize(data));
  if (
    actor.userId !== data.subjectUserId ||
    data.workspaceId !== workspaceIdFromDirectory(workspace) ||
    sha256Hex(payload) !== id ||
    !verifyArtifactBytesSignature({
      workspace,
      artifactKind: kind,
      bytes: payload,
      signature: envelope.signature,
    })
  )
    throw unavailable();
  const authorize = () => {
    if (
      localObservabilityPrincipal(workspace, session).userId !==
        data.subjectUserId ||
      grant(workspace, data.source, data.subjectUserId) !== data.grantHead
    )
      throw unavailable();
    current(data.issuedMs, data.expiresMs);
  };
  authorize();
  const span = resolveExact(workspace, data.source, data.payloadSha256);
  authorize();
  return span;
}

export function registerProjectTraceSharedReference(trace: Command) {
  const share = trace
    .command("share")
    .description("Share one verified receipt with a named local trace viewer");
  share
    .command("issue")
    .requiredOption("--project <id>")
    .requiredOption("--agent <id>")
    .requiredOption("--lease <id>")
    .requiredOption("--event <id>")
    .requiredOption("--event-hash <sha>")
    .requiredOption("--subject <user-id>")
    .requiredOption("--expires <unix-ms>")
    .requiredOption("--session-token-file <path>")
    .action(async (options) => {
      console.log(
        JSON.stringify(
          await issueSharedTraceReference(
            process.cwd(),
            options.sessionTokenFile,
            {
              source: {
                projectId: options.project,
                agentId: options.agent,
                leaseId: options.lease,
                eventId: options.event,
                eventHash: options.eventHash,
              },
              subjectUserId: options.subject,
              expiresMs: Number(options.expires),
            }
          )
        )
      );
    });
  share
    .command("open <reference>")
    .requiredOption("--session-token-file <path>")
    .action((id, options) => {
      console.log(
        JSON.stringify(
          openSharedTraceReference(process.cwd(), options.sessionTokenFile, id)
        )
      );
    });
}
