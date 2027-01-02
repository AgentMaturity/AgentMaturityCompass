import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { addUserAsync, initUsersConfigAsync, listUsers, revokeUserAsync, setUserPasswordAsync, setUserRoles, setUserRolesAsync, usersConfigSigPath } from "../../src/auth/authApi.js";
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
    // Nobody knows the password of the first person, so a new role would lock that person out.
    const me = { workspace, username: "this-computer" };
    await expect(setUserRolesAsync({ ...me, roles: ["OWNER"] })).rejects.toThrow("amc account");
    await expect(revokeUserAsync(me)).rejects.toThrow("amc account");
    await expect(setUserPasswordAsync({ ...me, password: randomUUID() })).rejects.toThrow("amc account");
    expect(() => setUserRoles({ ...me, roles: ["OWNER"] })).toThrow("amc account");
    expect(peopleState(workspace)).toBe("first");
    const { owner } = await initUsersConfigAsync({ workspace, username: "alex", password: randomUUID() });
    expect(owner.userId).toBe(user!.userId);
    expect(owner.createdTs).toBe(user!.createdTs);
    expect(owner.namedTs).toBeGreaterThanOrEqual(owner.createdTs);
    expect(peopleState(workspace)).toBe("owner");
    writeFileSync(usersConfigSigPath(workspace), "{}");
    await expect(ensureFirstPerson(workspace)).rejects.toThrow(/signature/);
  } finally { vi.unstubAllEnvs(); }
}, 120000);
