import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { addUserAsync, initUsersConfigAsync, listUsers, usersConfigSigPath } from "../../src/auth/authApi.js";
import { ensureFirstPerson, peopleState } from "../../src/auth/firstPerson.js";

test("two starts make one person, naming keeps the id, a broken signature stays closed", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "first-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    expect(peopleState(workspace)).toBe("nobody");
    const start = () => promisify(execFile)(process.execPath, ["--input-type=module", "-e",
      'import { ensureFirstPerson } from "./dist/auth/firstPerson.js"; await ensureFirstPerson(process.argv[1])', workspace]);
    await Promise.all([start(), start()]);
    expect(peopleState(workspace)).toBe("first");
    const [user] = listUsers(workspace);
    expect(user?.roles).toEqual(["OPERATOR"]);
    await expect(addUserAsync({ workspace, username: "other", roles: ["OWNER"], password: randomUUID() })).rejects.toThrow("amc account");
    const { owner } = await initUsersConfigAsync({ workspace, username: "alex", password: randomUUID() });
    expect(owner.userId).toBe(user!.userId);
    expect(owner.createdTs).toBe(user!.createdTs);
    expect(owner.namedTs).toBeGreaterThanOrEqual(owner.createdTs);
    expect(peopleState(workspace)).toBe("owner");
    writeFileSync(usersConfigSigPath(workspace), "{}");
    await expect(ensureFirstPerson(workspace)).rejects.toThrow(/signature/);
  } finally { vi.unstubAllEnvs(); }
}, 120000);
