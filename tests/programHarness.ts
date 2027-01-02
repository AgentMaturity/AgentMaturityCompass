import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { a4Workspace, serviceFor } from "./a4/a4Harness.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { trustWorkspace } from "../src/security/workspaceTrust.js";
import { handleStudioApiDelegation, type StudioApiAuthContext } from "../src/studio/apiDelegation.js";
import { nativeCsrfTokenForSession } from "../src/studio/nativeAdmission.js";
import * as mac from "../src/acp/client/helperMac.js";
import * as child from "node:child_process";

vi.mock("node:child_process", { spy: true });

export async function programStudio() {
  clearAgentMarkersForTest();
  const { workspace, owner, alice } = a4Workspace();
  trustWorkspace(workspace, "command");
  const home = realpathSync(mkdtempSync(join(tmpdir(), "program-test-")));
  const path = join(home, "codex"),
    standIn = join(home, "double.cjs");
  copyFileSync("/bin/echo", path);
  const verified = vi.spyOn(mac, "macInstallation").mockReturnValue({ path, home, current: () => true });
  const { spawn } = await vi.importActual<typeof child>("node:child_process");
  // Exercise actual file pins and process groups. Only the test program gets the pipes.
  const launches: string[][] = [];
  vi.spyOn(child, "spawn").mockImplementation(((command: string, args: string[], options: child.SpawnOptions) => {
    if (command !== path) throw new Error("Unexpected command");
    launches.push(args);
    return spawn(process.execPath, [standIn, ...args], options);
  }) as typeof spawn);
  writeFileSync(
    standIn,
    `
    if (process.argv[2]==="--version") console.log("codex-cli 1.2.3");
    else if (process.argv[2]==="login") console.error("Logged in using ChatGPT");
  `
  );
  const other = mkdtempSync(join(home, "other-"));
  copyFileSync("/bin/cat", join(other, "codex"));
  vi.stubEnv("PATH", other + ":" + process.env.PATH);
  const csrf = nativeCsrfTokenForSession({ nonce: randomUUID() });
  const person: StudioApiAuthContext = {
    isAdmin: false,
    agentId: null,
    username: "owner",
    roles: new Set(["OWNER"]),
    userId: owner.userId,
    sessionAuthSource: "LOCAL_USER",
    nativeCsrfToken: csrf,
  };
  const current = { auth: person as StudioApiAuthContext | null, writable: true };
  const service = serviceFor(workspace);
  const server = createServer(async (req, res) => {
    const handled = await handleStudioApiDelegation({
      workspace,
      pathname: req.url!.split("?")[0]!,
      method: req.method!,
      req,
      res,
      token: "",
      clientIp: "127.0.0.1",
      authenticate: () => current.auth,
      requireRoles: () => true,
      json: (to, status, value) => {
        to.statusCode = status;
        to.end(JSON.stringify(value));
      },
      apiLimiter: () => ({ allowed: true, limit: 9, remaining: 9, resetTs: 1, retryAfterSeconds: 0 }),
      privilegedApiLimiter: () => ({ allowed: true, limit: 9, remaining: 9, resetTs: 1, retryAfterSeconds: 0 }),
      setRateLimitHeaders: () => {},
      nativeTaskService: service,
      nativeExecutionAllowed: () => current.writable,
      nativeAllowedOrigins: [origin],
    });
    if (!handled) {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const base = origin + "/api/v1/program-chats";
  const call = async (suffix: string, input?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(base + suffix, {
      method: input === undefined ? "GET" : "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "x-amc-native-intent": "task-workspace-v1",
        "x-amc-native-csrf": csrf,
        ...headers,
      },
      body: JSON.stringify(input),
    });
    return { status: response.status, cache: response.headers.get("cache-control"), ...(await response.json()) };
  };
  const review = async () => {
    const offer = (await call("/helpers")).data.helpers.find((item: { id: string }) => item.id === "codex");
    const { reviewId, digest } = (await call("/helpers/codex/review", { digest: offer.digest })).data;
    return { reviewId, digest };
  };
  return {
    base,
    call,
    review,
    workspace,
    alice,
    person,
    current,
    verified,
    path,
    standIn,
    home,
    launches,
    async close() {
      server.closeAllConnections();
      server.close();
      await service.close();
    },
  };
}
