import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import {
  cleanupGovernanceFixtures,
  governanceFixture,
  loginAs,
} from "./governor/governanceFixture.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";
import { revokeSessionByToken } from "../src/auth/authApi.js";
import {
  changeTraceCase,
  createTraceCase,
} from "../src/casebooks/traceCaseReview.js";
import { getSigningKey, signHexDigest } from "../src/crypto/keys.js";
import {
  datasetFile,
  editDataset,
  readDatasetRevision,
} from "../src/eval/datasetRevisions.js";
import { evaluateExperimentGate } from "../src/experiments/experimentGatePolicy.js";
import { verifyDecisionPacket } from "../src/experiments/verifyDecisionPacket.js";
import { getSigningPublicKeyPem } from "../src/keys/signingKeys.js";
import { ensureLeaseRevocationStore } from "../src/leases/leaseCli.js";
import { createDecisionReader } from "../src/sdk/index.js";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { runFirstTraceProbe } from "../src/watch/otlpSetup.js";

afterEach(() => {
  cleanupGovernanceFixtures();
  vi.unstubAllEnvs();
});

test("the Studio endpoint and public SDK expose only authorized decision metadata", async () => {
  const { workspace } = governanceFixture();
  pinWorkspaceMonitor(workspace);
  ensureLeaseRevocationStore(workspace);
  const owner = loginAs(workspace, "decisions-owner", ["OWNER"]);
  const left = loginAs(workspace, "decisions-left", ["APPROVER"]);
  const right = loginAs(workspace, "decisions-right", ["APPROVER"]);
  const api = await startStudioApiServer({
    workspace,
    port: 0,
    host: "127.0.0.1",
    token: "local-test-admin",
  });
  const cookie = (user: typeof left) =>
    "amc_session=" + readFileSync(user.tokenFile, "utf8");
  const sdk = (user: typeof left) =>
    createDecisionReader({ baseUrl: api.url, sessionCookie: cookie(user) });
  try {
    const ownerSdk = sdk(owner),
      reviewer = sdk(left);
    const original = editDataset(workspace, "safe", "new", "create", (d) => {
      d.cases.push({
        id: "a",
        prompt: "secret prompt",
        expected: "secret reference",
      });
    });
    const current = editDataset(
      workspace,
      "safe",
      "existing",
      "append",
      (d) => {
        d.cases.push({ id: "b", prompt: "another private prompt" });
      }
    );
    const first = await ownerSdk.datasetRevision("safe", original.revision);
    expect(first).toMatchObject({
      revision: original.revision,
      exampleCount: 1,
      contentDigest: original.contentDigest,
      parent: null,
    });
    expect(await ownerSdk.datasetRevision("safe")).toMatchObject({
      revision: current.revision,
      exampleCount: 2,
      parent: first.revision,
    });
    expect(JSON.stringify(first)).not.toMatch(/secret|prompt|expected/);
    await expect(reviewer.datasetRevision("safe")).rejects.toThrow("403");
    await expect(ownerSdk.datasetRevision("../safe")).rejects.toThrow("400");
    await expect(ownerSdk.datasetRevision("absent")).rejects.toThrow("404");
    const legacyName = "oversize";
    writeFileSync(
      datasetFile(workspace, legacyName),
      JSON.stringify({
        name: legacyName,
        cases: [{ id: "large", prompt: "x".repeat(4 * 1024 * 1024) }],
      })
    );
    await expect(ownerSdk.datasetRevision(legacyName)).rejects.toThrow("503");
    expect(
      readDatasetRevision(workspace, legacyName).dataset.cases
    ).toHaveLength(1);
    const ancestor = editDataset(
      workspace,
      "deep",
      "new",
      "create",
      () => {}
    ).revision;
    for (let n = 1; n <= 32; n++)
      editDataset(workspace, "deep", "existing", "append", (d) => {
        d.description = String(n);
      });
    await expect(ownerSdk.datasetRevision("deep", ancestor)).rejects.toThrow(
      "503"
    );
    expect(readDatasetRevision(workspace, "deep", ancestor).revision).toBe(
      ancestor
    );
    expect(await reviewer.annotations()).toMatchObject({
      items: [],
      next: null,
      unavailable: 0,
    });
    vi.stubEnv("AMC_STUDIO_PORT", String(new URL(api.url).port));
    const result = await runFirstTraceProbe(
      { workspace, project: "support", agent: "default" },
      {}
    );
    const draft = await createTraceCase(workspace, owner.tokenFile, {
      dataset: "safe",
      expectedHead: current.revision,
      prompt: "secret question",
      reviewers: [left.userId, right.userId],
      source: {
        projectId: "support",
        agentId: "default",
        eventId: result.receipt.receiptId,
        leaseId: result.receipt.leaseId,
      },
    });
    expect((await reviewer.annotations()).items.map((item) => item.id)).toEqual(
      [draft.id]
    );
    expect(await reviewer.annotation(draft.id)).toMatchObject({
      id: draft.id,
      status: "pending",
      sequence: 0,
    });
    await expect(ownerSdk.annotation(draft.id)).rejects.toThrow("404");
    await changeTraceCase(
      workspace,
      left.tokenFile,
      draft.id,
      0,
      draft.rubricSha256,
      { action: "label", label: { kind: "reference", value: "secret result" } }
    );
    const submitted = await reviewer.annotation(draft.id);
    expect(submitted.status).toBe("submitted");
    expect(JSON.stringify(submitted)).not.toMatch(
      /secret|question|answer|reference/
    );
    expect((await reviewer.annotations()).items).toEqual([]);
    const body = {
      schemaVersion: 2,
      baseline: { trialId: "one" },
      candidate: { trialId: "two" },
      counts: { pairedCases: 0, excludedCases: 1 },
      runId: "private identifier",
      upliftValuePoints: 0,
      upliftSuccessRate: 0,
      valueUnit: "points",
      confidenceInterval95: null,
      cases: [{ prompt: "secret prompt", expected: "secret expected" }],
    };
    const hash = (v: unknown) => sha256Hex(canonicalize(v));
    const sign = (v: string) =>
      signHexDigest(v, getSigningKey(workspace, "artifact-seal"));
    const report = {
      ...body,
      reportJsonSha256: hash(body),
      reportSealSig: sign(hash(body)),
    };
    const policy = {
      minUpliftSuccessRate: 0,
      minUpliftValuePoints: 0,
      valueUnit: "points" as const,
    };
    const evaluated = evaluateExperimentGate(report, policy);
    const payload = {
      schema: "amc.experiment-decision/v1",
      algorithm: "paired-case-gate/v1",
      policy,
      admission: [],
      report,
      candidateConfigDigest: null,
      ...evaluated,
      decision: "abstain",
    };
    const packet = {
      payload,
      sha256: hash(payload),
      signature: sign(hash(payload)),
    };
    const replay = verifyDecisionPacket(
      packet,
      getSigningPublicKeyPem(workspace, "artifact-seal")
    );
    const packetPath = join(workspace, "local-test-packet.json"),
      keyPath = join(workspace, "trusted-test-key.pem");
    writeFileSync(packetPath, canonicalize(packet));
    writeFileSync(keyPath, getSigningPublicKeyPem(workspace, "artifact-seal"));
    const cli = spawnSync(
      process.execPath,
      [
        "--import",
        createRequire(import.meta.url).resolve("tsx/esm"),
        fileURLToPath(new URL("../src/amc.ts", import.meta.url)),
        "experiment",
        "packet",
        "verify",
        packetPath,
        "--key",
        keyPath,
      ],
      {
        cwd: workspace,
        encoding: "utf8",
        timeout: 60000,
      }
    );
    expect(cli.status, cli.stderr).toBe(0);
    expect(JSON.parse(cli.stdout)).toMatchObject({
      sha256: replay.sha256,
      status: replay.status,
    });
    const viaSdk = await ownerSdk.verifyPacket(packet);
    expect(viaSdk).toMatchObject({
      status: replay.status,
      decision: replay.decision,
      sha256: replay.sha256,
      comparison: { pairedCases: 0, excludedCases: 1, lower95: null },
    });
    expect(JSON.stringify(viaSdk)).not.toMatch(/secret|private identifier/);
    await expect(reviewer.verifyPacket(packet)).rejects.toThrow("403");
    await expect(
      ownerSdk.verifyPacket({ ...packet, signature: "invalid" })
    ).rejects.toThrow("422");
    expect(
      (
        await fetch(api.url + "/api/v1/decision-reads/packet", {
          method: "POST",
          headers: { cookie: cookie(owner) },
        })
      ).status
    ).toBe(403);
    revokeSessionByToken({
      workspace,
      token: readFileSync(left.tokenFile, "utf8"),
    });
    await expect(reviewer.annotation(draft.id)).rejects.toThrow("403");
    const openapi = generateFullOpenApiSpec().paths;
    for (const p of ["annotation", "annotations", "dataset-revision", "packet"])
      expect(openapi["/api/v1/decision-reads/" + p]).toBeDefined();
  } finally {
    await api.close();
  }
}, 90_000);

test("the reader rejects unbounded, malformed and invalid server responses before returning data", async () => {
  const reader = createDecisionReader({ baseUrl: "http://127.0.0.1:4318" });
  const fetchMock = vi.spyOn(globalThis, "fetch");
  try {
    fetchMock.mockResolvedValueOnce(new Response("x".repeat(256 * 1024 + 1)));
    await expect(reader.annotations()).rejects.toThrow("exceeds 256 KiB");
    fetchMock.mockResolvedValueOnce(new Response('{"schema":'));
    await expect(reader.annotations()).rejects.toThrow();
    const sample = {
      id: "a".repeat(64),
      sequence: 0,
      expiresAt: 123,
      rubricSha256: "b".repeat(64),
    };
    fetchMock.mockResolvedValueOnce(
      Response.json({
        schema: "amc.annotation-inbox/v1",
        items: Array(26).fill(sample),
        next: null,
        unavailable: 0,
      })
    );
    await expect(reader.annotations()).rejects.toThrow();
    fetchMock.mockResolvedValueOnce(
      Response.json({
        ...sample,
        schema: "amc.assigned-annotation/v1",
        status: "pending",
      })
    );
    await expect(reader.annotation("c".repeat(64))).rejects.toThrow(
      "different assignment"
    );
    fetchMock.mockResolvedValueOnce(
      Response.json({
        schema: "amc.dataset-revision-read/v1",
        dataset: "another",
        revision: sample.id,
        parent: null,
        contentDigest: sample.id,
        examplesDigest: sample.id,
        sourceDigest: null,
        exampleCount: 0,
      })
    );
    await expect(reader.datasetRevision("original")).rejects.toThrow(
      "different dataset"
    );
    fetchMock.mockResolvedValueOnce(
      Response.json({ data: { nativeCsrfToken: sample.id } })
    );
    fetchMock.mockResolvedValueOnce(
      Response.json({
        schema: "amc.decision-read/v1",
        scope: "historical-decision",
        sha256: sample.id,
        reportJsonSha256: sample.id,
        status: "pass",
        decision: "abstain",
        comparison: {
          pairedCases: null,
          excludedCases: null,
          candidateUnavailable: null,
          upliftSuccessRate: null,
          upliftValuePoints: null,
          valueUnit: null,
          lower95: null,
          upper95: null,
        },
      })
    );
    await expect(
      reader.verifyPacket({
        sha256: sample.id,
        payload: { report: { reportJsonSha256: sample.id } },
      })
    ).rejects.toThrow("inconsistent gate");
    await expect(
      reader.verifyPacket("x".repeat(32 * 1024 * 1024))
    ).rejects.toThrow("within 32 MiB");
    expect(fetchMock).toHaveBeenCalledTimes(7);
  } finally {
    fetchMock.mockRestore();
  }
});
