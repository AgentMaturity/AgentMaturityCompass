import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocalCredentialsService } from "../../src/credentials/localCredentialsService.js";
import { handleKeyProgramRoute } from "../../src/api/keyProgramRouter.js";
import type { OwnerRouteContext } from "../../src/api/ownerRoute.js";
import * as decisions from "../../src/llm/keyFromProgram.js";
import * as audit from "../../src/studio/studioAudit.js";
import * as keys from "../../src/mcp/mcpLook.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";

let root: string, workspace: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-program-")));
  workspace = join(root, "work");
  mkdirSync(workspace);
  vi.stubEnv("HOME", root);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

it.each(["chosen", "failed", "expired"])("the password program route records the decision without its private arguments (%s)", async outcome => {
  clearAgentMarkersForTest();
  const store = new LocalCredentialsService({ watch: false, includeDotenv: false, homeDir: root, workspace,
    env: { AMC_VAULT_PASSPHRASE: "credential-fixture-only" } });
  vi.spyOn(keys, "mcpKeyStore").mockReturnValue(store);
  const record = vi.spyOn(audit, "writeStudioAuditEventAsync").mockResolvedValue({ eventId: "one", receiptId: "one" });
  const keep = vi.spyOn(decisions, "keepProgram").mockImplementation(async (_store, _workspace, _ref, _program, _at, confirm) => {
    confirm?.();
    if (outcome === "failed") throw new Error("Program did not answer");
    return null;
  });
  const confirm = vi.fn(), owner = { userId: "owner", username: "Pat", confirm };
  const context = { workspace, nativeTasks: { owner, executionAllowed: () => true },
    revalidateAuthority: () => outcome !== "expired" } as unknown as OwnerRouteContext;
  const input = { provider: "openai", from: "own", words: [process.execPath, "private-entry"], password: "fixture-password" };
  const req = Readable.from([Buffer.from(JSON.stringify(input))]) as IncomingMessage;
  let status = 0, body = "";
  const res = { setHeader: vi.fn(), writeHead(code: number) { status = code; }, end(text: string) { body = text; } } as unknown as ServerResponse;
  expect(await handleKeyProgramRoute("/api/v1/key-program", "POST", req, res, context)).toBe(true);
  expect(confirm).toHaveBeenCalledWith(input.password, expect.objectContaining({ about: "the password program for a key" }));
  if (outcome === "expired") {
    expect(keep).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    return;
  }
  expect(status, body).toBe(outcome === "chosen" ? 200 : 409);
  if (outcome === "chosen") expect(JSON.parse(body)).toMatchObject({ data: { asks: basename(process.execPath) } });
  expect(record.mock.calls.map(([event]) => event.auditType)).toEqual(outcome === "chosen" ? ["KEY_PROGRAM_CHOSEN"] : ["KEY_PROGRAM_CHOSEN", "KEY_PROGRAM_FAILED"]);
  expect(record.mock.calls[0]![0].payload).toMatchObject({ user: "owner", by: "page", from: "own", wordsSha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(JSON.stringify(record.mock.calls) + body).not.toMatch(/private-entry|fixture-password/);
});
