import { verifyTrackedSessionToken } from "./authApi.js";
import { readPrivateTokenFile } from "../setup/nativeApprovalIdentity.js";

/** Named human access to observability data requires its originating local login and current user record. */
export function localObservabilityPrincipal(
  workspace: string,
  tokenFile: string
) {
  return verifyLocalObservabilityPrincipal(
    workspace,
    readPrivateTokenFile(tokenFile, "Observability session")
  );
}

export function verifyLocalObservabilityPrincipal(
  workspace: string,
  token: string
) {
  const session = verifyTrackedSessionToken({ workspace, token });
  const principal = session.payload;
  if (
    !session.ok ||
    session.authSource !== "LOCAL_USER" ||
    !principal ||
    principal.userId === "local-demo" ||
    principal.roles.includes("AGENT")
  )
    throw new Error("A tracked local human session is required.");
  return {
    userId: principal.userId,
    username: principal.username,
    roles: principal.roles,
  };
}
