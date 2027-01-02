import { Ajv2020 } from "ajv/dist/2020.js";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import type { OpenApiOperation } from "../src/studio/openapiTypes.js";
import { STATIONS, STATION_TITLES } from "../src/domains/stations.js";
import { complianceFrameworkFamilies } from "../src/compliance/frameworks.js";
import { FRAMEWORK_STATIONS } from "../src/compliance/stationTags.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initUsersConfig } from "../src/auth/authApi.js";

const TOKEN = "studio-read-routes-admin-token";
let root: string, runtime: Awaited<ReturnType<typeof startStudioApiServer>>;

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-studio-read-routes-")));
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace: root, username: "route-owner", password: randomUUID() });
  runtime = await startStudioApiServer({ workspace: root, host: "127.0.0.1", port: 4461, token: TOKEN });
}, 60_000);
afterAll(async () => {
  await runtime?.close();
  rmSync(root, { recursive: true, force: true });
});

async function get(path: string, token: string | null = TOKEN): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${runtime.url}${path}`, { headers: token === null ? {} : { "x-amc-admin-token": token } });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

describe("studio read routes", () => {
  it("the shared admin token cannot create approval rules", async () => {
    const path = join(root, ".amc", "approval-policy.yaml");
    expect(existsSync(path)).toBe(false);
    const response = await fetch(runtime.url + "/api/v1/policy/approval/init", {
      method: "POST", body: "{}", headers: { "x-amc-admin-token": TOKEN, "x-amc-native-intent": "task-workspace-v1", "content-type": "application/json" }
    });
    expect(response.status).toBe(403);
    expect(existsSync(path)).toBe(false);
  });

  it("refuses a request without the admin token", async () => {
    expect((await get("/ops/backup/status", null)).status).toBe(401);
    expect((await get("/ops/backup/status", "wrong-token")).status).toBe(401);
  });

  it("warns when the workspace has no recorded backup", async () => {
    const { status, body } = await get("/ops/backup/status");
    expect(status).toBe(200);
    expect(body).toMatchObject({ lastBackupTs: null, backupAgeDays: null, warning: true, backupEventHash: null });
    expect(typeof body.warningThresholdDays).toBe("number");
  });

  it("returns an empty outcome history for an agent without outcome reports", async () => {
    expect(await get("/outcomes/history?agentId=default&limit=5")).toEqual({ status: 200, body: { agentId: "default", rows: [] } });
  });

  it("selects a known framework, defaults only when omitted and refuses ambiguous scope", async () => {
    const named = await get("/compliance/report?framework=gdpr");
    expect(named.status).toBe(200);
    expect(named.body.framework).toBe("GDPR");
    expect((await get("/compliance/report")).body.framework).toBe("SOC2");
    for (const route of ["report", "fleet"]) {
      for (const query of ["framework=not-a-framework", "framework=", "framework=GDPR&framework=HIPAA",
        "station=unknown", "station=education&station=health", "window=0d", "window=7d&window=14d"]) {
        const response = await get("/compliance/" + route + "?" + query);
        expect(response, route + " " + query).toMatchObject({ status: 400, body: { error: expect.any(String) } });
        expect(response.body).not.toHaveProperty("coverage");
        expect(response.body).not.toHaveProperty("agents");
      }
    }
  });

  it("matches actual control replies to their own JSON schemas", async () => {
    const { paths, components } = generateFullOpenApiSpec();
    const ajv = new Ajv2020({ strict: false, validateFormats: false });
    for (const path of ["/compliance/verify", "/compliance/report", "/compliance/fleet"]) {
      const operation = paths[path]?.get as OpenApiOperation;
      const data = operation?.responses?.["200"] as { content: Record<string, { schema: object }> };
      expect(data, path).toBeDefined();
      const schema = ajv.compile({ components, ...data.content["application/json"]!.schema });
      const response = await get(path + (path.endsWith("verify") ? "" : "?framework=GDPR&station=governance"));
      expect(response.status, path).toBe(200);
      const valid = schema(response.body);
      expect(valid, path + " " + JSON.stringify(schema.errors)).toBe(true);
      expect(schema({}), path).toBe(false);
    }
  });

  it("offers all registered families and applies the same station filter to the agent and fleet", async () => {
    const catalog = await get("/compliance/verify");
    expect(catalog.status).toBe(200);
    expect(catalog.body.frameworks).toEqual(complianceFrameworkFamilies.map(({ framework, displayName }) =>
      ({ id: framework, name: displayName, stations: FRAMEWORK_STATIONS[framework] })));
    expect(catalog.body.stations).toEqual(STATIONS.map(id => ({ id, name: STATION_TITLES[id] })));
    const hipaa = "/compliance/report?framework=HIPAA&station=";
    const health = await get(hipaa + "health");
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({ framework: "HIPAA", station: "health" });
    expect((health.body.categories as unknown[]).length).toBeGreaterThan(0);
    const education = await get(hipaa + "education");
    expect(education.body).toMatchObject({ framework: "HIPAA", station: "education", categories: [], coverage: { score: null } });
    const report = education.body as { windowStartTs: number; windowEndTs: number };
    const path = "/compliance/fleet?framework=HIPAA&station=education&window=14d&windowEndTs=";
    for (const invalid of ["", "12.5", "-1", "invalid", String(Date.now() + 86400000), "1&windowEndTs=2"]) {
      expect((await get(path + invalid)).status, invalid).toBe(400);
    }
    const fleet = await get(path + report.windowEndTs);
    expect(fleet.body).toMatchObject({ windowStartTs: report.windowStartTs, windowEndTs: report.windowEndTs });
    expect(fleet.body).toMatchObject({ agents: [expect.objectContaining({ claim: expect.objectContaining({ claimLabel: expect.stringMatching(/Result:/) }) })] });
    expect(fleet.body).toMatchObject({ station: "education", framework: "HIPAA", agents: [
      { agentId: "default", score: null, satisfied: 0, missing: 0, notEvaluated: 0 }
    ] });
  });

  it("lists human users without credential material", async () => {
    const { status, body } = await get("/users");
    expect(status).toBe(200);
    const users = body.users as Array<Record<string, unknown>>;
    expect(users.map(user => [user.username, user.roles])).toEqual([["route-owner", ["OWNER"]]]);
    expect(Object.keys(users[0]!).sort()).toEqual(["createdTs", "roles", "status", "userId", "username"]);
  });
});

describe("studio users route without a users config", () => {
  it("answers a plain 404 that names the setup step instead of a server error", async () => {
    const bare = realpathSync(mkdtempSync(join(tmpdir(), "amc-studio-no-users-")));
    initWorkspace({ workspacePath: bare, trustBoundaryMode: "isolated" });
    const server = await startStudioApiServer({ workspace: bare, host: "127.0.0.1", port: 4462, token: TOKEN });
    try {
      const response = await fetch(`${server.url}/users`, { headers: { "x-amc-admin-token": TOKEN } });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "No console users are set up in this workspace yet. Run amc user init to create the first owner." });
    } finally {
      await server.close();
      rmSync(bare, { recursive: true, force: true });
    }
  });
});
