import type { IncomingMessage } from "node:http";
import { chatGPTAction, chatGPTConnection } from "../identity/chatgpt/session.js";
import { SignInRequired, TryLater, type OpenStore } from "../identity/chatgpt/keptSignIn.js";
import { agentMarker } from "../vault/operatorContext.js";
import { isDirectPerson } from "./directPerson.js";
import type { StudioApiAuthContext } from "./apiDelegation.js";
import type { Entry } from "./nativeTaskEntry.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError, type NativeTaskActor } from "./nativeTaskTypes.js";
import { recordedAiFailure, type AiFailure } from "../llm/aiFailures.js";
import { authenticatedHistory } from "./nativeTaskProjection.js";
import type { TurnFailure } from "./nativeResidency.js";

export interface PersonalPlan {
  signedIn(): Promise<boolean>;
  models?(): readonly { id: string; name: string }[] | undefined;
  open(model: string): Promise<{ secret: string; usableForMs: number }>;
  forget(): void;
}

export function localPlan(req: IncomingMessage, workspace: string, principalId: string, openStore: OpenStore,
  current: () => StudioApiAuthContext | null | undefined, writable: () => boolean): PersonalPlan | undefined {
  function eligible(): boolean {
    const auth = current();
    return !!auth && agentMarker() === null && !auth.isAdmin && !auth.agentId && !!auth.userId && !!auth.nativeCsrfToken && auth.userId !== "local-demo"
      && principalId === "session:LOCAL_USER:" + auth.userId && writable()
      && isDirectPerson(req, { authSource: auth.sessionAuthSource ?? "LOCAL_USER", roles: [...auth.roles] }, auth.thisComputer ? "OPERATOR" : "OWNER");
  }
  if (!eligible()) return undefined;
  const scope = { workspace, principalId, session: "", openStore };
  const check = () => { if (!eligible()) throw new SignInRequired(); };
  return {
    async signedIn() {
      try { return (await chatGPTAction(scope, "peek", check)).state === "connected"; }
      catch { return false; }
    },
    models() { try { return chatGPTConnection(scope).models(); } catch { return undefined; } },
    async open(model) {
      try { return await chatGPTConnection(scope).open(model, check); }
      catch (error) {
        if (error instanceof TryLater) throw new NativeTaskServiceError("CHATGPT_LATER", 503, error.message);
        throw new NativeTaskServiceError("CHATGPT_SIGN_IN", 409, "Sign in to ChatGPT and choose a model from your list.");
      }
    },
    forget() { try { chatGPTConnection(scope).forget(); } catch { /* Already disconnected. */ } }
  };
}

export function assertPersonal(actor: NativeTaskActor, d: Pick<NativeTaskDescriptor, "provider" | "tools" | "detached">): void {
  if (d.provider !== "chatgpt" && d.provider !== "ondevice") return;
  if (d.tools !== "none" || d.detached || actor.demo || !actor.principalId.startsWith("session:LOCAL_USER:") || !actor.plan)
    throw new NativeTaskServiceError("PERSON_ONLY", 403, "Open AMC directly on this computer for a personal chat without tools.");
}

export async function personalLaunch(actor: NativeTaskActor, entry: Entry): Promise<string | undefined> {
  const d = entry.descriptor;
  if (d.trial) return;
  assertPersonal(actor, d);
  if (d.provider !== "chatgpt") return;
  if (!d.model || d.principalId !== actor.principalId || !actor.plan) throw new NativeTaskServiceError("PERSON_ONLY", 403, "Use your own ChatGPT sign-in.");
  const { secret, usableForMs } = await actor.plan.open(d.model);
  if (!Number.isFinite(usableForMs) || usableForMs <= 60_000) throw new NativeTaskServiceError("CHATGPT_SIGN_IN", 409, "Sign in to ChatGPT again.");
  entry.planStopsAt = Date.now() + usableForMs - 60_000;
  entry.forgetPlan = actor.plan.forget;
  return secret;
}

export function runtimeEnd(entry: Entry): number {
  return Math.min(entry.runtimeStartedAt + entry.times.lifetimeMs, entry.planStopsAt ?? Infinity);
}

export async function endPlanChats(entries: Iterable<Entry>, principalId: string, stop: (entry: Entry) => Promise<void>): Promise<void> {
  await Promise.all(Array.from(entries).filter(({ descriptor: d }) => d.principalId === principalId && d.provider === "chatgpt")
    .filter(e => e.client || e.preparation || e.state === "starting").map(e => stop(e)));
}

/** Read only the last settlement of this turn, from authenticated evidence. Never display a remote message. */
export function lastAiFailure(workspace: string, entry: Entry, previousEnding: string | null, revision: number): TurnFailure | null {
  const d = entry.descriptor;
  if (!d.sessionId || d.trial || d.provider === "stub" || d.detached) return null;
  try {
    const rows = authenticatedHistory(workspace, d.sessionId, d.agentId).events;
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]!;
      if (row.id === previousEnding || row.event_type === "turn/start" || row.event_type === "request/response") break;
      if (row.event_type !== "request/failure") continue;
      const { providerId, failure, residency, httpStatus } = JSON.parse(row.meta_json);
      if (providerId !== d.provider || !failure) return null;
      if (residency) { // the check of where words may go stopped it. Only the two reasons about the own address of an AI have words of their own
        const code = recordedAiFailure(false, failure.code, failure.message);
        return code === null ? null : { kind: "ai", revision, code };
      }
      if (failure.code === "TIMEOUT") {
        const duration = /^model stream (?:connect|first-byte|idle) timeout after (\d+)ms$/.exec(failure.message);
        if (duration) {
          let attempts = 0;
          for (let j = i - 1; j >= 0; j--) {
            const type = rows[j]!.event_type;
            if (type === "turn/start" || type === "request/response") break;
            if (type === "request/header") attempts++;
          }
          const asked = attempts === 1 ? "once" : attempts === 2 ? "twice" : `${attempts} times`;
          if (attempts) entry.silence = `The AI sent nothing for ${Number(duration[1]) / 60_000} minutes. AMC asked ${asked}.`;
        }
      }
      const known = recordedAiFailure(d.provider === "chatgpt", failure.code, failure.message);
      const code = known !== "SUMMARY_REFUSED" && d.tools === "web" && (httpStatus === 400 || httpStatus === 403) ? "WEB_REFUSED" : known;
      if (!code) return null;
      if (failure.code === "AUTH") entry.forgetPlan?.();
      const delay = failure.providerRetryAfterMs;
      const returnsAt = Number.isSafeInteger(delay) && delay >= 0 && row.ts + delay <= 8640000000000000 ? row.ts + delay : undefined;
      return { kind: "ai", revision, code, ...(returnsAt !== undefined ? { returnsAt } : {}) };
    }
  } catch { /* An unauthenticated or unavailable failure cannot supply a reason. */ }
  return null;
}

export function aiView(d: NativeTaskDescriptor): { failure?: AiFailure } & Pick<NativeTaskDescriptor, "settings" | "fast"> & { setup?: string; asking?: "untrusted" | "plan" } {
  const f = d.lastFailure;
  return { ...(d.settings === undefined ? {} : { settings: d.settings }), ...(d.fast ? { fast: true } : {}), ...(d.setup === undefined ? {} : { setup: d.setup.name }),
    ...(d.approvalMode === undefined || d.approvalMode === "default" ? {} : { asking: d.approvalMode }),
    ...(f?.kind === "ai" && f.revision === d.revision ? { failure: { code: f.code, ...(f.returnsAt === undefined ? {} : { returnsAt: f.returnsAt }) } } : {}) };
}
