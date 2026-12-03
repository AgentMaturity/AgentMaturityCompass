import type { IncomingMessage } from "node:http";
import {
  localObservabilityPrincipal,
  verifyLocalObservabilityPrincipal,
} from "../auth/observabilityPrincipal.js";
import { parseCookieHeader } from "../auth/sessionTokens.js";

/** Request credentials live only for the current call. Each use checks the browser policy and signed live session. */
export class BrowserReviewSession {
  constructor(
    private readonly request: IncomingMessage,
    private readonly recheckAdmission: () => void
  ) {}
  current(workspace: string) {
    this.recheckAdmission();
    const cookie = parseCookieHeader(
      this.request.headers.cookie,
      "amc_session"
    );
    if (!cookie) throw new Error("A tracked local human session is required.");
    return verifyLocalObservabilityPrincipal(workspace, cookie);
  }
}

export type TraceReviewCredential = string | BrowserReviewSession;
export function currentReviewPrincipal(
  workspace: string,
  credential: TraceReviewCredential
) {
  return typeof credential === "string"
    ? localObservabilityPrincipal(workspace, credential)
    : credential.current(workspace);
}
