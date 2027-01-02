import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { addUser, createSession, initUsersConfig } from "../../src/auth/authApi.js";
import { NATIVE_CSRF_HEADER, nativeCsrfTokenForSession } from "../../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { unlockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

const PASSPHRASE = "store-id-fixture-passphrase";
type Role = "OWNER" | "OPERATOR" | "AUDITOR" | "VIEWER";

export interface StoreFixture { base: string; workspace: string; scratch: string }
interface Answer { status: number; text: string }
export interface StudioFixture extends StoreFixture {
  url: string;
  get(path: string, role?: Role): Promise<Answer>;
  post(path: string, body: unknown, role?: Role): Promise<Answer>;
}

/** Real workspaces and Studio servers for tests about ids that name a file; `cleanUp` belongs in afterEach. */
export function storeIdFixture(): { workspace(): StoreFixture; studio(): Promise<StudioFixture>; cleanUp(): Promise<void> } {
  const previous = process.env.AMC_VAULT_PASSPHRASE;
  const roots: string[] = [], servers: Array<() => Promise<void>> = [];
  const workspace = (): StoreFixture => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "amc-store-ids-")));
    roots.push(base);
    const dir = join(base, "workspace"), scratch = join(base, "scratch-outside");
    mkdirSync(dir);
    mkdirSync(scratch);
    process.env.AMC_VAULT_PASSPHRASE = PASSPHRASE;
    initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated", witnessing: false });
    unlockVault(dir, PASSPHRASE);
    return { base, workspace: dir, scratch };
  };
  return {
    workspace,
    async studio() {
      const fixture = workspace();
      // What the console sends with each request of a signed-in person.
      const session = (user: ReturnType<typeof addUser>): Record<string, string> => {
        const { token, payload } = createSession({ workspace: fixture.workspace, user });
        return { cookie: `amc_session=${token}`, [NATIVE_CSRF_HEADER]: nativeCsrfTokenForSession(payload) };
      };
      const people: Partial<Record<Role, Record<string, string>>> = {
        OWNER: session(initUsersConfig({ workspace: fixture.workspace, username: "owner", password: "owner-password" }).owner)
      };
      const person = (role: Role) => people[role] ??= session(addUser({
        workspace: fixture.workspace, username: role.toLowerCase(), roles: [role], password: `${role.toLowerCase()}-password` }));
      const api = await startStudioApiServer({ workspace: fixture.workspace, host: "127.0.0.1", port: 0, token: "test-admin-token" });
      servers.push(() => api.close());
      const call = async (path: string, role: Role, init: RequestInit): Promise<Answer> => {
        const response = await fetch(`${api.url}${path}`, { ...init, headers: { "content-type": "application/json", ...person(role),
          ...(init.method === undefined ? {} : { origin: api.url }) } });
        return { status: response.status, text: await response.text() };
      };
      return {
        ...fixture,
        url: api.url,
        get: (path, role = "VIEWER") => call(path, role, {}),
        post: (path, body, role = "OWNER") => call(path, role, { method: "POST", body: JSON.stringify(body) })
      };
    },
    async cleanUp() {
      while (servers.length > 0) await servers.pop()!();
      while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
      if (previous === undefined) delete process.env.AMC_VAULT_PASSPHRASE;
      else process.env.AMC_VAULT_PASSPHRASE = previous;
    }
  };
}

/** The id that a plain join under `folder` would turn into `target`. */
export const idLeadingTo = (folder: string, target: string): string => relative(folder, target);
export const enc = encodeURIComponent;

/** Every file under `dir`, relative to it; [] when it does not exist. */
export function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => relative(dir, join(entry.parentPath, entry.name))).sort();
}
