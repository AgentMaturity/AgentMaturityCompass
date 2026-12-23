/** Whose lines a chat may use, and whether a project allows them. Nothing that does not fit ever becomes somebody else's file. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const regulated = vi.hoisted(() => ({ on: false }));
vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
vi.mock("../../src/leases/regulatedProfile.js", async importOriginal => {
  const real = await importOriginal<typeof import("../../src/leases/regulatedProfile.js")>();
  return { ...real, regulatedLeaseProfile: (folder: string) => regulated.on ? { regulated: true, maxLeaseTtlMs: null, verified: true } : real.regulatedLeaseProfile(folder) };
});

import { addUser, initUsersConfig, revokeUser, usersConfigPath } from "../../src/auth/authApi.js";
import { managedFloorReport } from "../../src/managed/managedReport.js";
import { initWorkspace } from "../../src/workspace.js";
import { aboutYouAllowed, browserPerson, terminalPerson } from "../../src/you/aboutYouPerson.js";
import { installLayer, layer, removeLayer } from "../helpers/managedLayer.js";

const account = "0b8b7a52-3f43-4c1b-9d7e-2f6a5c1d0e9f";
let workspace = "";
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "about-you-person-fixture");
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-person-")));
});
afterEach(() => { regulated.on = false; removeLayer(); vi.unstubAllEnvs(); rmSync(workspace, { recursive: true, force: true }); });

describe("the person in the browser", () => {
  test("is the account of the sign-in, on this computer and on a shared server", () => {
    expect(browserPerson(`session:LOCAL_USER:${account}`)).toBe(account);
    expect(browserPerson(`LOCAL_USER:${account}`)).toBe(account);
    expect(browserPerson(`session:WORKSPACE_ROUTER:${account}`)).toBe(account);
  });

  test("is nobody for the administrator token, the demo and anything else", () => {
    for (const principal of [undefined, "", "bootstrap-admin", "session:LOCAL_USER:local-demo", "agent:default", account,
      `session:OTHER:${account}`, `session:LOCAL_USER:${account}/../x`, `session:LOCAL_USER:${account.toUpperCase()}`]) {
      expect(browserPerson(principal), String(principal)).toBeNull();
    }
  });
});

describe("the person in the terminal", () => {
  const me = userInfo().username;
  const workspaceWithAccounts = (username: string) => {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    return initUsersConfig({ workspace, username, password: "correct-horse-battery-staple" }).owner;
  };

  test("is this computer when the folder has no accounts", () => {
    expect(terminalPerson(workspace)).toBe("this-computer");
  });

  test("is the account with the name of the computer account", () => {
    const owner = workspaceWithAccounts(me);
    expect(terminalPerson(workspace)).toBe(owner.userId);
  });

  test("is this computer, not the other person, when no active account has that name", () => {
    const owner = workspaceWithAccounts("someone-else");
    expect(terminalPerson(workspace)).toBe("this-computer");
    addUser({ workspace, username: me, roles: ["OPERATOR"], password: "correct-horse-battery-staple" });
    expect(terminalPerson(workspace)).not.toBe("this-computer");
    expect(terminalPerson(workspace)).not.toBe(owner.userId);
    revokeUser({ workspace, username: me });
    expect(terminalPerson(workspace)).toBe("this-computer");
  });

  test("is nobody when the list of accounts was changed by hand", () => {
    workspaceWithAccounts(me);
    writeFileSync(usersConfigPath(workspace), "v: 1\nupdatedTs: 1\nusers: []\n");
    expect(terminalPerson(workspace)).toBeNull();
  });
});

describe("whether a project allows it", () => {
  test("is on in an ordinary project", () => {
    expect(aboutYouAllowed(workspace)).toEqual({ allowed: true, reason: null });
  });

  test("is off in a regulated project until the organisation switches it on", () => {
    regulated.on = true;
    expect(aboutYouAllowed(workspace)).toEqual({ allowed: false, reason: expect.stringMatching(/^This project is regulated\..*organisation/) });
    installLayer({});
    expect(aboutYouAllowed(workspace).allowed).toBe(false);
    installLayer({ person: { aboutYou: true } });
    expect(aboutYouAllowed(workspace)).toEqual({ allowed: true, reason: null });
  });

  test("is off where AMC cannot check the rules, for example in the home folder, and says so", () => {
    // AMC keeps its checkpoints in the home folder, and it does not trust checkpoints inside the folder they stand for.
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(workspace, ".amc", "control-checkpoints"));
    expect(aboutYouAllowed(workspace)).toEqual({ allowed: false, reason: "AMC cannot check the rules of this folder, so no AI gets your lines here. If this is your home folder, go to another folder." });
  });

  test("is off everywhere when the organisation switched it off, or when its settings cannot be read", () => {
    installLayer({ person: { aboutYou: false } });
    expect(aboutYouAllowed(workspace)).toEqual({ allowed: false, reason: expect.stringMatching(/^Your organisation switched this off/) });
    rmSync(join(layer.dir!, "managed-roots.json"));
    expect(aboutYouAllowed(workspace)).toEqual({ allowed: false, reason: expect.stringMatching(/^AMC cannot read your organisation's settings/) });
  });

  test("stands in the organisation's list of settings", () => {
    installLayer({ person: { aboutYou: true } });
    expect(managedFloorReport().settings.find(row => row.setting === "person.aboutYou")).toMatchObject({ floor: true, source: "managed", clamped: false });
  });
});
