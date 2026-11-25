import { openSessionEventStore, resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import type { SessionOpenParams } from "./sessionApiTypes.js";
import { bindNativeStart } from "./sessionNativeStart.js";
import type { SessionResumeNotice } from "./sessionOrphanDisposition.js";
import { SessionService } from "./sessionService.js";

const notices = new WeakMap<SessionService, () => SessionResumeNotice | undefined>();

/** Prepare the normal native writer. It stays bound to this identity until its opening row lands. */
export function createNativeSessionService(workspace: string, sessionId: string): SessionService {
  const backend = resolveSessionStoreBackend(workspace);
  if (backend === "postgres") return new SessionService(workspace);
  const { readNotice, beforeWriterOpen } = bindNativeStart(workspace, backend, sessionId);
  const service = new SessionService(workspace, openSessionEventStore(workspace, backend, { beforeWriterOpen }));
  notices.set(service, readNotice);
  return service;
}

export function startNativeSessionService(workspace: string, params: SessionOpenParams & { readonly sessionId: string }): SessionService {
  const service = createNativeSessionService(workspace, params.sessionId);
  try {
    service.open(params);
    return service;
  } catch (error) {
    service.disposeWithoutClosing();
    throw error;
  }
}

export function nativeStartNotice(service: SessionService): { readonly orphanSessions?: SessionResumeNotice } {
  const notice = notices.get(service)?.();
  return notice === undefined ? {} : { orphanSessions: notice };
}
