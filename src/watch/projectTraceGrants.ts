import { realpathSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { activeUserRecord } from "../auth/authApi.js";
import type { UserRole } from "../auth/roles.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { readSignedControlJournal } from "../lifecycle/signedControlJournal.js";
import { captureSignedControlJournalAppend, retryOnControlJournalConflict } from "../lifecycle/signedControlJournalAsync.js";
import { physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";

const kind = "project-trace-grants" as const;
const scope = z.object({
  subjectUserId: z.string().min(1).max(255),
  hostAuthority: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  projectId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  agentId: z.string().regex(/^[a-zA-Z0-9_-]{1,255}$/),
});
const grant = scope.extend({ expiresMs: z.number().int().positive().safe() }).strict();
export const traceGrantChange = z.discriminatedUnion("action", [
  grant.extend({ action: z.literal("issue") }).strict(),
  scope.extend({ action: z.literal("revoke") }).strict(),
]);
const state = z.object({
  version: z.literal(1), workspaceId: z.string().min(1), grants: z.array(grant).max(1024),
}).strict();
type SubjectScope = z.infer<typeof scope>;
export class TraceGrantInputError extends Error {}
export class TraceAccessDenied extends Error {}
const maxLifetime = 7 * 24 * 60 * 60 * 1000;

export function traceMemberRoles(roles: Iterable<UserRole>): boolean {
  const assigned = new Set(roles);
  return !assigned.has("AGENT") && (assigned.has("VIEWER") || assigned.has("AUDITOR") || assigned.has("OPERATOR"));
}
function matches(a: SubjectScope, b: SubjectScope) {
  return a.hostAuthority === b.hostAuthority && a.subjectUserId === b.subjectUserId && a.agentId === b.agentId && a.projectId === b.projectId;
}
function settings(input: string) {
  const workspace = realpathSync(input);
  const workspaceId = workspaceIdFromDirectory(workspace);
  const journalDir = join(workspace, ".amc", kind);
  const checkPath = () => {
    if (physicalPathWithMissingSuffix(journalDir) !== journalDir) throw new Error("Trace grant journal path changed.");
  };
  checkPath();
  return { workspace, controlKind: kind, journalDir, workspaceId, checkPath, parsePayload(payload: unknown) {
    const value = state.parse(payload);
    if (value.workspaceId !== workspaceId) throw new Error("Trace grant workspace differs.");
    return value;
  }};
}

export function projectTraceGrantHead(workspace: string, subject: SubjectScope): string | null {
  if (!scope.safeParse(subject).success) return null;
  const config = settings(workspace);
  const head = readSignedControlJournal(config);
  return head.payload?.grants.some(row => matches(row, subject) && Date.now() < row.expiresMs) ? head.entrySha256 : null;
}

export function hasProjectTraceGrant(workspace: string, subject: SubjectScope): boolean {
  return projectTraceGrantHead(workspace, subject) !== null;
}

/** getOwner authenticates the original request each time, including during signing and before publication. */
export async function changeProjectTraceGrant(workspace: string, raw: unknown, getOwner: () => string,
  currentHostSubject?: (userId: string) => string | null) {
  const config = settings(workspace);
  const change = traceGrantChange.parse(raw);
  if (change.hostAuthority && !currentHostSubject) throw new TraceAccessDenied();
  const owner = getOwner();
  const check = () => {
    config.checkPath();
    if (getOwner() !== owner) throw new TraceAccessDenied();
    if (change.action === "issue") {
      if (change.hostAuthority) {
        if (currentHostSubject!(change.subjectUserId) !== change.hostAuthority) throw new TraceGrantInputError("Select an active member of this host workspace.");
      } else {
        const member = activeUserRecord(config.workspace, change.subjectUserId);
        if (!member || member.userId === "local-demo" || !traceMemberRoles(member.roles) || member.roles.includes("OWNER"))
          throw new TraceGrantInputError("Select an active local viewer, auditor or operator.");
      }
      const now = Date.now();
      if (change.expiresMs <= now || change.expiresMs > now + maxLifetime)
        throw new TraceGrantInputError("The grant must expire in the next seven days.");
    }
  };
  const lock = <T>(operation: () => T): T => withControlFileLock({ root: join(config.workspace, ".amc"), name: kind, operation });
  return retryOnControlJournalConflict(async () => {
    const captured = lock(() => {
      check();
      const previous = readSignedControlJournal({ ...config, recoverPendingPublication: true });
      const list = previous.payload?.grants ?? [];
      const current = list.find(row => matches(row, change));
      if ((change.action === "revoke" && !current) || (change.action === "issue" && current?.expiresMs === change.expiresMs))
        return { revision: previous.revision };
      const grants = list.filter(row => !matches(row, change) && row.expiresMs > Date.now());
      if (change.action === "issue") {
        if (grants.length >= 1024) throw new TraceGrantInputError("The workspace has reached its active trace grant limit.");
        grants.push(grant.parse({hostAuthority: change.hostAuthority, subjectUserId: change.subjectUserId, projectId: change.projectId, agentId: change.agentId, expiresMs: change.expiresMs}));
      }
      const payload = state.parse({version: 1, workspaceId: config.workspaceId, grants});
      return { captured: captureSignedControlJournalAppend({ ...config, previous, payload, metadata: {ownerUserId: owner, ...change} }) };
    });
    if (!captured.captured) return {action: change.action, revision: captured.revision!, changed: false};
    const prepared = await captured.captured.prepare(check);
    const head = lock(() => { check(); return prepared.publish(); });
    return {action: change.action, revision: head.revision, changed: true};
  });
}
