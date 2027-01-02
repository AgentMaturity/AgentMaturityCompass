import { mkdtempSync, readFileSync, realpathSync, existsSync, mkdirSync, readdirSync, rmSync, renameSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHostUser, createWorkspaceRecord, getWorkspaceRecord, initHostDb, openHostDb } from "../src/workspaces/hostDb.js";
import { hostWorkspaceDeleteCli, hostWorkspacePurgeCli } from "../src/workspaces/hostCli.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";
import { hostDeletedWorkspacesDir, hostWorkspaceDir } from "../src/workspaces/workspacePaths.js";
import { WorkspaceRuntimeClosingError, WorkspaceRuntimeRegistry } from "../src/workspaces/workspaceRuntimeRegistry.js";
import { registerTenant } from "../src/compliance/dataResidency.js";
import { initLegalHoldRegistry, issueScopedLegalHold } from "../src/residency/legalHoldRegistry.js";
import { initWorkspace } from "../src/workspace.js";
import { hostFixtureLogin } from "./helpers/ownerFactor.js";

describe("archiving a hosted workspace", () => {
  let host: string;
  let router: Awaited<ReturnType<typeof startWorkspaceRouter>> | undefined;
  const status = (id: string) => getWorkspaceRecord(host, id)?.status;
  function audit() {
    const db = openHostDb(host);
    try {
      return db.db.prepare("SELECT actor_username, meta_json FROM host_audit WHERE event_type = 'WORKSPACE_DELETED'")
        .all() as { actor_username: string | null; meta_json: string }[];
    } finally { db.close(); }
  }
  function register(id: string) {
    createWorkspaceRecord({ hostDir: host, workspaceId: id, name: id });
    return hostWorkspaceDir(host, id);
  }
  function seed(id: string) {
    const path = register(id);
    mkdirSync(join(path, ".amc"), { recursive: true });
    writeFileSync(join(path, "record"), id);
    return path;
  }
  beforeEach(() => {
    host = realpathSync(mkdtempSync(join(tmpdir(), "amc-archive-contract-")));
    initHostDb(host);
  });
  afterEach(async () => {
    try { await router?.close(); }
    finally { router = undefined; vi.unstubAllEnvs(); rmSync(host, { recursive: true, force: true }); }
  });

  it("never prints a retained path for a missing, unknown or already archived workspace", () => {
    register("missing");
    expect(() => hostWorkspaceDeleteCli(host, "missing")).toThrow(/unavailable|missing/i);
    expect(status("missing")).toBe("ACTIVE");
    const unknown = hostWorkspaceDir(host, "unknown");
    mkdirSync(unknown);
    expect(() => hostWorkspaceDeleteCli(host, "unknown")).toThrow();
    expect(existsSync(unknown)).toBe(true);
    expect(audit()).toEqual([]);
    const original = seed("kept");
    const retained = hostWorkspaceDeleteCli(host, "kept");
    expect(existsSync(original)).toBe(false);
    expect(readFileSync(join(retained, "record"), "utf8")).toBe("kept");
    expect(status("kept")).toBe("DELETED");
    expect(() => hostWorkspaceDeleteCli(host, "kept")).toThrow();
    expect(audit()).toHaveLength(1);
    expect(JSON.parse(audit()[0]!.meta_json)).toMatchObject({ workspaceId: "kept", tombstone: retained });
  });

  it("refuses redirected paths without marking the workspace deleted", () => {
    const source = seed("office");
    const archive = hostDeletedWorkspacesDir(host);
    const alternate = join(host, "alternate");
    renameSync(archive, alternate);
    symlinkSync(alternate, archive, "junction");
    expect(() => hostWorkspaceDeleteCli(host, "office")).toThrow();
    expect(readFileSync(join(source, "record"), "utf8")).toBe("office");
    expect(readdirSync(alternate)).toEqual([]);
    expect(status("office")).toBe("ACTIVE");
    expect(audit()).toEqual([]);
  });

  it.each(["original", "retained"])("resumes only the verified %s folder after interruption", (location) => {
    const original = seed("interrupt");
    const handle = openHostDb(host);
    try {
      handle.db.exec(`CREATE TRIGGER archive_fixture_failure BEFORE INSERT ON host_audit
        WHEN NEW.event_type = 'WORKSPACE_DELETED' BEGIN SELECT RAISE(ABORT,'fixture interruption'); END;`);
    } finally { handle.close(); }
    expect(() => hostWorkspaceDeleteCli(host, "interrupt")).toThrow(/recover|incomplete|suspended/i);
    expect(status("interrupt")).toBe("SUSPENDED");
    expect(() => hostWorkspacePurgeCli(host, "interrupt")).toThrow();
    expect(existsSync(original)).toBe(false);
    expect(audit()).toEqual([]);
    const archived = readdirSync(hostDeletedWorkspacesDir(host));
    expect(archived).toHaveLength(1);
    expect(readFileSync(join(hostDeletedWorkspacesDir(host), archived[0]!, "workspaces", "interrupt", "record"), "utf8")).toBe("interrupt");
    const db = openHostDb(host);
    try {
      const row = db.db.prepare("SELECT meta_json FROM host_audit WHERE event_type = 'WORKSPACE_ARCHIVE_STARTED'").get() as { meta_json: string };
      expect(JSON.parse(row.meta_json)).toMatchObject({ workspaceId: "interrupt", tombstone: join(hostDeletedWorkspacesDir(host), archived[0]!, "workspaces", "interrupt") });
    } finally { db.close(); }
    const moved = join(hostDeletedWorkspacesDir(host), archived[0]!, "workspaces", "interrupt");
    expect(() => hostWorkspaceDeleteCli(host, "interrupt")).toThrow();
    const repaired = openHostDb(host);
    try { repaired.db.exec("DROP TRIGGER archive_fixture_failure"); }
    finally { repaired.close(); }
    renameSync(moved, original);
    mkdirSync(join(moved, ".amc"), { recursive: true });
    expect(() => hostWorkspaceDeleteCli(host, "interrupt", { resume: true })).toThrow();
    expect(status("interrupt")).toBe("SUSPENDED");
    expect(audit()).toEqual([]);
    renameSync(original, join(host, "offline"));
    expect(() => hostWorkspaceDeleteCli(host, "interrupt", { resume: true })).toThrow();
    expect(audit()).toEqual([]);
    renameSync(moved, join(host, "misplaced"));
    renameSync(join(host, "offline"), location === "original" ? original : moved);
    expect(hostWorkspaceDeleteCli(host, "interrupt", { resume: true })).toBe(moved);
    expect(audit()).toHaveLength(1);
    expect(status("interrupt")).toBe("DELETED");
    expect(readFileSync(join(moved, "record"), "utf8")).toBe("interrupt");
    expect(() => hostWorkspaceDeleteCli(host, "interrupt", { resume: true })).toThrow();
  });

  it("never treats an active record or a lookalike directory as a purge target", () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "host-purge-only-fixture");
    const source = register("care");
    initWorkspace({ workspacePath: source, trustBoundaryMode: "isolated" });
    expect(() => hostWorkspaceDeleteCli(host, "care", { resume: true })).toThrow();
    expect(() => hostWorkspacePurgeCli(host, "care")).toThrow();
    expect(status("care")).toBe("ACTIVE");
    expect(existsSync(source)).toBe(true);
    const retained = hostWorkspaceDeleteCli(host, "care");
    renameSync(retained, join(host, "offline"));
    const other = join(hostDeletedWorkspacesDir(host), "care_another-folder");
    mkdirSync(other);
    expect(() => hostWorkspacePurgeCli(host, "care")).toThrow();
    expect(existsSync(other)).toBe(true);
    mkdirSync(join(retained, ".amc"), { recursive: true });
    expect(() => hostWorkspacePurgeCli(host, "care")).toThrow();
    expect(existsSync(retained)).toBe(true);
    renameSync(retained, join(host, "another"));
    renameSync(join(host, "offline"), retained);
    initLegalHoldRegistry(retained, { rebind: true });
    hostWorkspacePurgeCli(host, "care");
    expect(existsSync(retained)).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(join(host, "another"))).toBe(true);
    expect(() => hostWorkspacePurgeCli(host, "care")).toThrow();
  });

  it("refuses a missing register for purge and an active hold on any part of a workspace", () => {
    seed("blank");
    const blank = hostWorkspaceDeleteCli(host, "blank");
    expect(() => hostWorkspacePurgeCli(host, "blank")).toThrow(/hold|register/i);
    expect(readFileSync(join(blank, "record"), "utf8")).toBe("blank");
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "host-hold-only-fixture");
    const original = register("records");
    initWorkspace({ workspacePath: original, trustBoundaryMode: "isolated" });
    registerTenant({ tenantId: "acme", workspaceId: "records", region: "eu-west-1" }, original);
    issueScopedLegalHold({ workspace: original,
      scope: { tenantId: "acme", workspaceIds: [], sessionIds: ["one"], dataKinds: ["blobs"] },
      reason: "preserve one record", issuedBy: "legal" });
    expect(() => hostWorkspaceDeleteCli(host, "records")).toThrow(/hold|register/i);
    expect(status("records")).toBe("ACTIVE");
    expect(existsSync(join(original, ".amc"))).toBe(true);
    const second = register("other");
    initWorkspace({ workspacePath: second, trustBoundaryMode: "isolated" });
    const retained = hostWorkspaceDeleteCli(host, "other");
    registerTenant({ tenantId: "acme", workspaceId: "other", region: "eu-west-1" }, retained);
    issueScopedLegalHold({ workspace: retained,
      scope: { tenantId: "acme", workspaceIds: ["other"], sessionIds: ["one"], dataKinds: ["blobs"] },
      reason: "pending case after archive", issuedBy: "legal" });
    expect(() => hostWorkspacePurgeCli(host, "other")).toThrow(/hold|register/i);
    expect(existsSync(join(retained, ".amc"))).toBe(true);
    const db = openHostDb(host);
    try {
      expect(db.db.prepare("SELECT event_id FROM host_audit WHERE event_type = 'WORKSPACE_PURGED'").all()).toEqual([]);
    } finally { db.close(); }
  });

  it("reports the observed directory, stops only that workspace and refuses to archive it twice", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "host-archive-only-fixture");
    createHostUser({ hostDir: host, username: "admin", password: "admin-pass-123", isHostAdmin: true });
    register("missing");
    for (const id of ["office", "other"]) {
      const workspacePath = register(id);
      initWorkspace({ workspacePath, trustBoundaryMode: "isolated" });
      writeFileSync(join(workspacePath, "record"), id);
    }
    router = await startWorkspaceRouter({ hostDir: host, host: "127.0.0.1", port: 0, defaultWorkspaceId: "other" });
    const origin = "http://127.0.0.1:" + router.port;
    async function post(path: string, body: unknown, cookie = "") {
      return fetch(origin + path, { method: "POST", headers: { "Content-Type": "application/json", cookie },
        body: JSON.stringify(body), redirect: "manual" });
    }
    const login = await post("/host/api/login", { username: "admin", password: "admin-pass-123", ...hostFixtureLogin(host) });
    expect(login.status).toBe(200);
    const cookie = login.headers.getSetCookie()[0]!.split(";")[0]!;
    const archive = (workspaceId: string) => post("/host/api/workspaces/delete", { workspaceId }, cookie);
    const open = async (id: string) => {
      const response = await fetch(origin + "/host/api/workspaces/" + id + "/open", { headers: { cookie }, redirect: "manual" });
      expect(response.status).toBe(302);
      return cookie + "; " + response.headers.getSetCookie()[0]!.split(";")[0]!;
    };
    const read = (id: string, session: string) => fetch(origin + "/w/" + id + "/api/status", { headers: { cookie: session } });
    const office = await open("office"), other = await open("other");
    expect((await read("office", office)).status).toBe(200);
    expect((await read("other", other)).status).toBe(200);
    const refused = await archive("missing");
    expect(refused.status).toBe(409);
    expect(await refused.json()).not.toHaveProperty("tombstone");
    expect(status("missing")).toBe("ACTIVE");
    const response = await archive("office");
    expect(response.status).toBe(200);
    const result = await response.json() as { tombstone: string };
    expect(readFileSync(join(result.tombstone, "record"), "utf8")).toBe("office");
    expect(status("office")).toBe("DELETED");
    expect((await archive("office")).status).toBe(409);
    expect((await read("office", office)).status).toBe(404);
    expect(existsSync(hostWorkspaceDir(host, "office"))).toBe(false);
    expect((await read("other", other)).status).toBe(200);
    expect(audit()).toHaveLength(1);
    expect(audit()[0]?.actor_username).toBe("admin");
    expect(JSON.parse(audit()[0]!.meta_json)).toMatchObject({ workspaceId: "office", tombstone: result.tombstone });
  }, 120_000);
});

it("holds new starts while an in-flight workspace stops and closes it exactly once on concurrent shutdown", async () => {
  const registry = new WorkspaceRuntimeRegistry<{ close(): Promise<void> }>();
  let release!: () => void;
  const closed = new Promise<void>(resolve => { release = resolve; });
  const close = vi.fn(() => closed);
  const start = registry.getOrCreate("office", async () => ({ close }));
  const publish = vi.fn();
  const retiring = registry.withStoppedWorkspace("office", publish);
  await expect(registry.getOrCreate("office", async () => ({ close }))).rejects.toBeInstanceOf(WorkspaceRuntimeClosingError);
  await start;
  const shutdown = registry.close();
  release();
  await Promise.all([expect(retiring).rejects.toBeInstanceOf(WorkspaceRuntimeClosingError), shutdown]);
  expect(publish).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});
