import { provePasswordOwner, type AuthenticatorPrompt } from "./ownerProof.js";
import { activeUserRecord, authenticateUser, createPasswordSession, revokeSessionByToken, verifyTrackedSessionToken } from "./authApi.js";
import { OWN_PASSWORD_NEEDED, ownPasswordHere } from "./firstPassword.js";
import { recoveryWords } from "./passwordRecoveryWords.js";

/** `typed`: a person typed this password a moment ago. A wrong one then gets the way back instead of the short refusal for programs. */
type TypedOrRead = { username: string; currentPassword: string; readCode?: AuthenticatorPrompt; typed?: true };
export type PasswordProof = { token: string } | TypedOrRead;

const help = "Prove a current session with --current-password-file or --session-file. An owner can reset another account.";

/** Hold the same authority through signing and publication. A freshly proved password grants no general API access. */
export async function withPasswordSession<T>(
  workspace: string, target: string, ownerOnly: boolean, proof: PasswordProof | undefined,
  operation: (assertAuthorized: () => void, by: { userId: string; username: string }) => Promise<T>
): Promise<T> {
  if (!proof) throw new Error(help);
  const signIn = async ({ username, currentPassword, readCode, typed }: TypedOrRead) => {
    const auth = authenticateUser({ workspace, username, password: currentPassword });
    if (!auth.ok || !auth.user) throw new Error(typed && auth.error === "invalid credentials" ? recoveryWords.forgotten(username) : help);
    const ownerGeneration = await provePasswordOwner(workspace, auth.user, readCode);
    return (await createPasswordSession({ workspace, user: auth.user, ownerGeneration, scope: "user_password", ttlMs: 5 * 60_000 })).token;
  };
  const token = "token" in proof ? proof.token : await signIn(proof);
  const proven = () => {
    const { ok, payload, authSource, error } = verifyTrackedSessionToken({ workspace, token, acceptScope: "user_password" });
    // With a password that somebody else made, a person may do one thing: choose an own one.
    const { username, userId } = payload ?? {};
    if (error === OWN_PASSWORD_NEEDED && username && userId) {
      if (!ownerOnly && username === target) return { userId, username };
      throw new Error(ownPasswordHere(activeUserRecord(workspace, userId) ?? { username }));
    }
    if (!ok || !payload || authSource !== "LOCAL_USER" ||
        (!payload.roles.includes("OWNER") && (ownerOnly || payload.username !== target))) throw new Error(help);
    return { userId: payload.userId, username: payload.username };
  };
  try {
    const by = proven();
    return await operation(() => { proven(); }, by);
  } finally {
    if (!("token" in proof)) revokeSessionByToken({ workspace, token });
  }
}
