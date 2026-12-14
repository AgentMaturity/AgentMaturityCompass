import { provePasswordOwner, type AuthenticatorPrompt } from "./ownerProof.js";
import { authenticateUser, createPasswordSession, revokeSessionByToken, verifyTrackedSessionToken } from "./authApi.js";

export type PasswordProof = { token: string } | { username: string; currentPassword: string; readCode?: AuthenticatorPrompt };

const help = "Prove a current session with --current-password-file or --session-file. An owner can reset another account.";

/** Hold the same authority through signing and publication. A freshly proved password grants no general API access. */
export async function withPasswordSession<T>(
  workspace: string, target: string, ownerOnly: boolean, proof: PasswordProof | undefined,
  operation: (assertAuthorized: () => void) => Promise<T>
): Promise<T> {
  if (!proof) throw new Error(help);
  const signIn = async (username: string, password: string, readCode?: AuthenticatorPrompt) => {
    const auth = authenticateUser({ workspace, username, password });
    if (!auth.ok || !auth.user) throw new Error(help);
    const ownerGeneration = await provePasswordOwner(workspace, auth.user, readCode);
    return (await createPasswordSession({ workspace, user: auth.user, ownerGeneration, scope: "user_password", ttlMs: 5 * 60_000 })).token;
  };
  const token = "token" in proof ? proof.token : await signIn(proof.username, proof.currentPassword, proof.readCode);
  const assertAuthorized = () => {
    const { ok, payload, authSource } = verifyTrackedSessionToken({ workspace, token, acceptScope: "user_password" });
    if (!ok || !payload || authSource !== "LOCAL_USER" ||
        (!payload.roles.includes("OWNER") && (ownerOnly || payload.username !== target))) throw new Error(help);
  };
  try {
    assertAuthorized();
    return await operation(assertAuthorized);
  } finally {
    if (!("token" in proof)) revokeSessionByToken({ workspace, token });
  }
}
