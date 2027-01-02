import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { createSessionAsync, listUsers } from "../../src/auth/authApi.js";
import { ensureFirstPerson } from "../../src/auth/firstPerson.js";
import { nativeCsrfTokenForSession } from "../../src/studio/nativeAdmission.js";
import { pathToFileURL } from "node:url";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

export async function studio() {
  for (const key of [...AGENT_ENV_MARKERS, "CI", "GITHUB_ACTIONS"]) vi.stubEnv(key, undefined);
  const workspace = mkdtempSync(join(tmpdir(), "front-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(workspace, "credentials.json"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  await ensureFirstPerson(workspace);
  const user = listUsers(workspace)[0]!;
  const token = randomUUID();
  const { startStudioApiServer } = await import(pathToFileURL(join(process.cwd(), "dist/studio/studioServer.js")).href) as typeof import("../../src/studio/studioServer.js");
  const start = () => startStudioApiServer({ workspace, token, host: "127.0.0.1", port: 0 });
  const server = await start();
  const base = server.url;
  const headers = async (scope: "a4_comment" | "this_computer" = "this_computer") => {
    const signed = await createSessionAsync({ workspace, user, scope });
    return { cookie: "amc_session=" + signed.token, "x-amc-native-csrf": nativeCsrfTokenForSession(signed.payload),
      "x-amc-native-intent": "task-workspace-v1", origin: base, "content-type": "application/json" };
  };
  const post = (path: string, body: unknown, extra = {}) => fetch(base + path, {
    method: "POST", headers: { origin: base, "content-type": "application/json", ...extra }, body: JSON.stringify(body)
  });
  return { workspace, base, token, user, headers, post, start, close: async () => { await server.close(); vi.unstubAllEnvs(); } };
}
