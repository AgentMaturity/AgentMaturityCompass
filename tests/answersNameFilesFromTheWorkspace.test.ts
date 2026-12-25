import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { startBridgeServer } from "../src/bridge/bridgeServer.js";
import { initIdentityConfig } from "../src/identity/identityConfig.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import { notaryInitCli } from "../src/notary/notaryCli.js";
import { loadNotaryConfig, saveNotaryConfig } from "../src/notary/notaryConfigStore.js";
import { startNotaryServer } from "../src/notary/notaryServer.js";
import { answerJson, bindAnswerWorkspace } from "../src/utils/answerJson.js";
import { initHostDb } from "../src/workspaces/hostDb.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";
import { freePort } from "./helpers/nativeContainment.js";
import { enc, storeIdFixture } from "./helpers/storeIdFixture.js";

// An answer over HTTP says which of AMC's files it means, not where the workspace lies on the computer.
const fixture = storeIdFixture(), roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fixture.cleanUp();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

const answer = (workspace: string | null, status: number, body: unknown): unknown => {
  const response = {};
  if (workspace !== null) bindAnswerWorkspace(response, workspace);
  return JSON.parse(answerJson(response, status, body));
};

describe("what an answer says about a file", () => {
  test("AMC's own files are named from the workspace folder, by either name the disk has for it", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "amc-answers-")));
    roots.push(base);
    const real = join(base, "workspace"), link = join(base, "link");
    mkdirSync(real);
    symlinkSync(real, link);
    for (const workspace of [real, link]) {
      const own = join(real, ".amc", "trust.yaml");
      expect(answer(workspace, 200, { signature: { path: own, sigPath: `${own}.sig`, reason: null }, files: [{ outFile: own }] }))
        .toEqual({ signature: { path: ".amc/trust.yaml", sigPath: ".amc/trust.yaml.sig", reason: null }, files: [{ outFile: ".amc/trust.yaml" }] });
      expect(answer(workspace, 200, { workspace: real, roleWorkspace: join(real, ".amc"), exports: [{ file: own }], refs: [own, "ev_1"] }))
        .toEqual({ workspace: "workspace", roleWorkspace: ".amc", exports: [{ file: ".amc/trust.yaml" }], refs: [".amc/trust.yaml", "ev_1"] });
      expect(answer(workspace, 404, { error: `case file not found: ${own}`, code: "MISSING" })).toEqual({ error: "case file not found: .amc/trust.yaml", code: "MISSING" });
      expect(answer(workspace, 409, { error: `Not an AMC workspace: ${real}`, reason: `open '${own}'` }))
        .toEqual({ error: "Not an AMC workspace: the workspace folder", reason: "open '.amc/trust.yaml'" });
      const missing = `Error: ENOENT: no such file or directory, stat '${join(real, "no-such.file")}'`, named = "Error: ENOENT: no such file or directory, stat 'no-such.file'";
      for (const status of [200, 422]) {
        expect(answer(workspace, status, { ok: false, errors: [missing, { code: "UNREADABLE", message: `cannot read ${own}` }, 7],
          report: { artifact: { kind: "benchmark", path: join(real, "no-such.file") }, integrity: { errors: [missing] } } }))
          .toEqual({ ok: false, errors: [named, { code: "UNREADABLE", message: "cannot read .amc/trust.yaml" }, 7],
            report: { artifact: { kind: "benchmark", path: "no-such.file" }, integrity: { errors: [named] } } });
      }
      expect(answer(workspace, 201, { workflowPath: join(real, ".github", "workflows", "amc.yml"), path: join(real, ".github", "workflows", "own.yml") }))
        .toEqual({ workflowPath: ".github/workflows/amc.yml", path: join(real, ".github", "workflows", "own.yml") });
      const others = `not here: ${real}-other/x, ${real}.old, ${real}`;
      expect(answer(workspace, 400, { error: `${others}.` })).toEqual({ error: `not here: ${real}-other/x, ${real}.old, the workspace folder.` });
    }
  });

  test("the person's own folders, texts and commands stay as they are", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "amc-answers-")));
    roots.push(base);
    const own = join(base, ".amc", "hook.sh"), project = join(base, "project");
    const body = { cwd: base, dir: base, path: project, command: own, args: ["--state", own], content: `see ${own}`, message: own, other: { path: `${base}-copy/.amc/x` } };
    expect(answer(base, 200, body)).toEqual(body);
    expect(answer(base, 403, { ...body, refusedBy: { metaPath: own } })).toEqual({ ...body, refusedBy: { metaPath: own } });
    expect(answer(null, 200, { path: own })).toEqual({ path: own });
  });

  test("Studio and /api/v1 answers do not hold the place of the workspace", async () => {
    const f = await fixture.studio();
    for (const [route, file] of [["/trust/status", "trust.yaml"], ["/org", "org.yaml"], ["/api/v1/adapters/verify", "adapters.yaml.sig"],
      ["/api/v1/gateway/verify", "gateway.yaml"], ["/api/v1/vault/status", "vault.amcvault"], ["/compliance/report?framework=SOC2", ""], ["/api/v1/config/status", ""]] as const) {
      const read = await f.get(route);
      expect(read.status, `${route} ${read.text}`).toBe(200);
      expect(read.text, route).not.toContain(f.base);
      if (file) expect(read.text, route).toContain(`".amc/${file}"`);
      else expect(read.text, route).toContain('"workspace":"workspace"');
    }
  }, 120_000);

  test("a check that finds no file and a new CI workflow do not hold the place of the workspace", async () => {
    const f = await fixture.studio();
    for (const route of ["/api/v1/benchmarks/verify", "/api/v1/crypto/cert/verify-revocation"]) {
      const checked = await f.post(route, { file: "no-such.file" });
      expect([checked.status, checked.text.includes("'no-such.file'"), checked.text.includes(f.base)], `${route} ${checked.text}`).toEqual([200, true, false]);
    }
    const made = await f.post("/api/v1/ci/init", { agentId: "default" });
    expect([made.status, made.text.includes('"workflowPath":".github/workflows/amc.yml"'), made.text.includes(f.base)], made.text).toEqual([201, true, false]);
  }, 120_000);

  test("a team run, the standard and a trust token do not hold the place of the workspace", async () => {
    const f = await fixture.studio();
    const run = await f.post("/org/runs", { roles: ["REV_QA_LEAD"], goal: "Check the release notes" });
    expect(run.status, run.text).toBe(201);
    const { artifact } = JSON.parse(run.text) as { artifact: { orgRunId: string; workspace: string; roles: Array<{ roleWorkspace: string; scope: { allowedWriteRoots: string[] } }> } };
    const own = `.amc/org/runs/${artifact.orgRunId}/roles/REV_QA_LEAD`, role = artifact.roles[0]!;
    expect([artifact.workspace, role.roleWorkspace, role.scope.allowedWriteRoots]).toEqual(["workspace", own, [own, "AMC_OS/INBOX/REV_QA_LEAD.md"]]);
    const token = await f.post("/api/v1/passport/trust-token/issue", { agentId: "default", claims: [], secret: "made-for-this-test" });
    expect([token.status, (JSON.parse(token.text) as { data: { issuer: { workspaceId: string } } }).data.issuer.workspaceId], token.text).toEqual([201, "default"]);
    const standard = await f.post("/standard/generate", {}), read = await f.get(`/org/runs/${artifact.orgRunId}`);
    expect([standard.status, read.status]).toEqual([200, 200]);
    for (const { text } of [run, token, standard, read]) expect(text).not.toContain(f.base);
  }, 120_000);

  test("a notary that cannot sign answers the code, and prints the cause where it runs", async () => {
    const notaryDir = mkdtempSync(join(tmpdir(), "amc-answers-notary-"));
    roots.push(notaryDir);
    vi.stubEnv("AMC_NOTARY_AUTH_SECRET", "answers-auth-secret");
    vi.stubEnv("AMC_NOTARY_PASSPHRASE", "answers-first-passphrase");
    await notaryInitCli({ notaryDir });
    const config = loadNotaryConfig(notaryDir);
    saveNotaryConfig(notaryDir, { notary: { ...config.notary, bindHost: "127.0.0.1", port: await freePort() } });
    vi.stubEnv("AMC_NOTARY_PASSPHRASE", "answers-other-passphrase");
    const printed = vi.spyOn(console, "error").mockImplementation(() => undefined), notary = await startNotaryServer({ notaryDir });
    try {
      const ready = await fetch(`${notary.url}/readyz`);
      expect([ready.status, ((await ready.json()) as { reasons: string[] }).reasons]).toEqual([503, ["SIGNER_INIT_FAILED"]]);
      expect(printed.mock.calls.flat().join(" ")).toContain("SIGNER_INIT_FAILED: ");
    } finally {
      await notary.close();
    }
  }, 60_000);

  test("the bridge and the host router name a file from the folder they serve", async () => {
    const f = fixture.workspace(), hostDir = join(f.base, "host");
    const { token } = issueLeaseForCli({ workspace: f.workspace, workspaceId: workspaceIdFromDirectory(f.workspace), agentId: "default", ttl: "10m",
      scopes: "bridge:report", routes: "/openai", models: "*", rpm: 60, tpm: 200_000 });
    const blobs = join(f.workspace, ".amc", "blobs");
    if (existsSync(blobs)) renameSync(blobs, `${blobs}-away`);
    writeFileSync(blobs, "not a folder");
    const bridge = await startBridgeServer({ workspace: f.workspace, host: "127.0.0.1", port: 0, gatewayBaseUrl: "http://127.0.0.1:1" });
    try {
      const read = await fetch(`http://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/bridge/evidence`, { method: "POST",
        headers: { "content-type": "application/json", "x-amc-lease": token }, body: JSON.stringify({ event_type: "note", session_id: "s-1", payload: { note: "x" } }) });
      const { error } = (await read.json()) as { error: string };
      expect([read.status, error.includes("'.amc/blobs"), error.includes(f.base)], error.replaceAll(f.base, "")).toEqual([400, true, false]);
    } finally {
      await bridge.close();
    }
    vi.stubEnv("AMC_HOST_VAULT_PASSPHRASE", "answers-host-passphrase");
    initHostDb(hostDir);
    initIdentityConfig(hostDir);
    rmSync(join(hostDir, "host-vault", "auditor_ed25519.pub"));
    const router = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: 0 });
    try {
      const read = await fetch(`http://127.0.0.1:${router.port}/host/api/auth/me`), answered = (await read.json()) as { error: string; reason: string };
      expect([read.status, answered.error, answered.reason.includes("auditor_ed25519.pub"), answered.reason.includes(f.base)], answered.reason.replaceAll(f.base, ""))
        .toEqual([503, "IDENTITY_CONFIG_UNTRUSTED", true, false]);
    } finally {
      await router.close();
    }
  }, 120_000);
});

describe("answers that must not tell whether a file exists", () => {
  test("the key list takes the names of its four keys and nothing else", async () => {
    const f = await fixture.studio();
    writeFileSync(join(f.scratch, "there_ed25519.pub"), "a file of somebody else");
    for (const kind of ["monitor", "auditor", "lease", "session"]) {
      const read = await f.get(`/api/v1/vault/keys?kind=${kind}`);
      expect([read.status, JSON.parse(read.text).data.kind], kind).toEqual([200, kind]);
    }
    const refused = await Promise.all(["there", "not-there"].map(async (name) => {
      const kind = join("..", "..", "..", "scratch-outside", name), read = await f.get(`/api/v1/vault/keys?kind=${enc(kind)}`);
      return [read.status, (JSON.parse(read.text) as { error: string }).error];
    }));
    expect(refused).toEqual([[400, "kind must be one of: monitor, auditor, lease, session"], [400, "kind must be one of: monitor, auditor, lease, session"]]);
  }, 120_000);

  test("a list of controlled files outside the agent's own folder gets one answer, there or not", async () => {
    const f = await fixture.studio();
    writeFileSync(join(f.scratch, "there.json"), "{}");
    for (const name of ["there.json", "not-there.json"]) {
      const read = await f.get(`/api/v1/enforce/resources/manifest?agentId=default&manifestPath=${enc(join(f.scratch, name))}`);
      expect([read.status, (JSON.parse(read.text) as { error: string }).error], name).toEqual([409, "MANIFEST_PATH_INVALID"]);
    }
  }, 120_000);
});
