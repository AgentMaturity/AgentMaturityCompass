import { randomBytes } from "node:crypto";
import { execFileSync, fork, type ChildProcess } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import {
  createBackupAsync,
  restoreBackup,
} from "../../src/ops/backup/backupEngine.js";
import {
  ensureLeaseRevocationStore,
  issueLeaseForCli,
} from "../../src/leases/leaseCli.js";
import {
  listProjectedSpans,
  projectionLeaseRoute,
} from "../../src/watch/traceProjection.js";
import { closeAllSqlitePools } from "../../src/storage/sqlitePool.js";
import { lockVault } from "../../src/vault/vault.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import {
  pinWorkspaceMonitor,
  workspaceKeyTrust,
} from "../helpers/trustContext.js";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const previous = "489a8132e8059153ff9586d71afd126731e88425";
const next = "08638d4ce62f0abdb66e64032e645b751fe24d37";
const group = { agentId: "transition-agent", projectId: "transition" };
const traceId = "b".repeat(32);

function snapshotRevision(root: string, revision: string) {
  const path = join(root, revision),
    tar = join(root, revision + ".tar");
  mkdirSync(path);
  execFileSync(
    "git",
    [
      "archive",
      "--format=tar",
      "--output=" + tar,
      revision,
      "src",
      "package.json",
      "tsconfig.json",
      "pnpm-lock.yaml",
    ],
    { cwd: repository }
  );
  execFileSync("tar", ["-xf", tar, "-C", path]);
  rmSync(tar);
  symlinkSync(
    join(repository, "node_modules"),
    join(path, "node_modules"),
    "dir"
  );
  writeFileSync(
    join(path, "serve.mjs"),
    `
    import {createServer} from "node:http";
    import {handleOtlpHttp} from "./src/watch/otlpReceiver.ts";
    const server=createServer((req,res)=>{
      const url=new URL(req.url,"http://127.0.0.1");
      handleOtlpHttp({workspace:process.argv[2],req,res,pathname:url.pathname,url}).catch(()=>res.destroy());
    });
    server.listen(0,"127.0.0.1",()=>process.send({port:server.address().port}));
    process.on("message",msg=>{if(msg==="stop"){server.close(()=>process.exit(0));server.closeIdleConnections();}});
    process.on("disconnect",()=>process.exit(1));
  `
  );
  return path;
}

async function startReceiver(
  path: string,
  workspace: string,
  children: Set<ChildProcess>
) {
  const child = fork(join(path, "serve.mjs"), [workspace], {
    cwd: path,
    execArgv: [
      "--import",
      join(repository, "node_modules/tsx/dist/loader.mjs"),
    ],
    silent: true,
    env: { ...process.env, AMC_NO_AUTO_REBUILD: "1", TSX_DISABLE_CACHE: "1" },
  });
  children.add(child);
  let startupError = "";
  child.stderr!.on("data", (data: Buffer) => {
    startupError = (startupError + data.toString()).slice(-2500);
  });
  child.stdout!.resume();
  const endpoint = await new Promise<string>((ok, fail) => {
    const timer = setTimeout(
      () => fail(Error("Receiver did not start: " + startupError)),
      45000
    );
    child.once("error", (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      fail(Error("Receiver exited " + code + ": " + startupError));
      children.delete(child);
    });
    child.once("message", (msg) => {
      clearTimeout(timer);
      ok("http://127.0.0.1:" + (msg as { port: number }).port + "/v1/traces");
    });
  });
  return {
    endpoint,
    stop: async () => {
      if (child.exitCode !== null) return;
      await new Promise<void>((ok, fail) => {
        child.once("exit", (code) =>
          code === 0 ? ok() : fail(Error("Receiver did not drain cleanly."))
        );
        child.send("stop");
      });
    },
  };
}

function send(url: string, token: string, body: string) {
  return fetch(url, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "x-amc-lease": token },
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  }).then(async (res) => {
    await res.arrayBuffer();
    return {
      status: res.status,
      recorded: res.headers.get("x-amc-otlp-recorded"),
      duplicates: res.headers.get("x-amc-otlp-duplicates"),
      retry: res.headers.get("retry-after"),
    };
  });
}
const round = (n: number) => Math.round(n * 100) / 100;
const spanId = (i: number) => i.toString(16).padStart(16, "0");

test.skipIf(process.env.AMC_QUAL_TRACE_TRANSITION !== "1")(
  "two pinned receiver revisions overlap on a disposable SQLite copy and preserve retries at a verified cutoff",
  async () => {
    const root = realpathSync(
      mkdtempSync(join(tmpdir(), "amc-trace-transition-"))
    );
    const seed = join(root, "seed"),
      live = join(root, "live"),
      recovered = join(root, "recovered");
    const children = new Set<ChildProcess>();
    const proxy = createServer();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", randomBytes(32).toString("hex"));
    vi.stubEnv("AMC_BACKUP_PASSPHRASE", randomBytes(32).toString("hex"));
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
    try {
      const trees = [
        snapshotRevision(root, previous),
        snapshotRevision(root, next),
      ] as const;
      const lockHash = sha256Hex(
        readFileSync(join(trees[0], "pnpm-lock.yaml"))
      );
      expect(sha256Hex(readFileSync(join(trees[1], "pnpm-lock.yaml")))).toBe(
        lockHash
      );
      expect(sha256Hex(readFileSync(join(repository, "pnpm-lock.yaml")))).toBe(
        lockHash
      );
      const receivers = trees.map((dir) =>
        sha256Hex(readFileSync(join(dir, "src/watch/otlpReceiver.ts")))
      );
      expect(receivers[0]).not.toBe(receivers[1]);
      mkdirSync(seed);
      initWorkspace({ workspacePath: seed, trustBoundaryMode: "isolated" });
      pinWorkspaceMonitor(seed);
      const trust = workspaceKeyTrust(seed);
      ensureLeaseRevocationStore(seed);
      const lease = (rpm: number) =>
        issueLeaseForCli({
          workspace: seed,
          workspaceId: "default",
          agentId: group.agentId,
          claimKind: "synthetic_example",
          ttl: "15m",
          scopes: "hook:observe",
          routes:
            "/hooks/otlp/v1/traces," + projectionLeaseRoute(group.projectId),
          models: "*",
          rpm,
          tpm: 1,
        }).token;
      const token = lease(90),
        limited = lease(2);
      const epoch = BigInt(Date.now()) * 1000000n;
      const body = (first: number, count = 1) =>
        JSON.stringify({
          resourceSpans: [
            {
              scopeSpans: [
                {
                  spans: Array.from({ length: count }, (_, i) => ({
                    traceId,
                    spanId: spanId(first + i),
                    name: "local-transition",
                    kind: 1,
                    startTimeUnixNano: (epoch + BigInt(first + i)).toString(),
                    endTimeUnixNano: (epoch + BigInt(first + i + 1)).toString(),
                  })),
                },
              ],
            },
          ],
        });
      const read = (where: string) =>
        listProjectedSpans(where, { ...group, traceId, limit: 100 }).spans;
      const ids = (rows: ReturnType<typeof read>) =>
        rows
          .map((r) => [r.spanId, r.eventId, r.eventHash, r.payloadSha256])
          .sort((a, b) => a[0]!.localeCompare(b[0]!));
      const seedServer = await startReceiver(trees[0], seed, children);
      expect(await send(seedServer.endpoint, token, body(1))).toMatchObject({
        status: 200,
        recorded: "1",
      });
      await seedServer.stop();
      const original = ids(read(seed));
      closeAllSqlitePools();
      cpSync(seed, live, { recursive: true });
      expect(ids(read(live))).toEqual(original);
      const old = await startReceiver(trees[0], live, children),
        updated = await startReceiver(trees[1], live, children);
      // The loopback proxy drops the caller connection only after a real upstream commit and response.
      let lostAcknowledgement: Awaited<ReturnType<typeof send>> | undefined;
      proxy.on("request", async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        try {
          lostAcknowledgement = await send(
            old.endpoint,
            token,
            Buffer.concat(chunks).toString("utf8")
          );
        } finally {
          res.destroy();
        }
      });
      await new Promise<void>((ok) => proxy.listen(0, "127.0.0.1", ok));
      const lostURL =
        "http://127.0.0.1:" +
        (proxy.address() as { port: number }).port +
        "/v1/traces";
      await expect(send(lostURL, token, body(2))).rejects.toThrow();
      expect(lostAcknowledgement).toMatchObject({ status: 200, recorded: "1" });
      const beforeRetry = ids(read(live));
      expect(await send(updated.endpoint, token, body(2))).toMatchObject({
        status: 200,
        recorded: "0",
        duplicates: "1",
      });
      expect(ids(read(live))).toEqual(beforeRetry);
      const burst = performance.now();
      const overlap = await Promise.all(
        Array.from({ length: 4 }, (_, i) =>
          send(
            i % 2 ? old.endpoint : updated.endpoint,
            token,
            body(10 + 4 * i, 4)
          )
        )
      );
      expect(overlap.every((a) => a.status === 200 && a.recorded === "4")).toBe(
        true
      );
      const overlapMs = performance.now() - burst;
      // Database-backed per-lease rate admission is shared across both process versions.
      const offered = Array.from({ length: 4 }, (_, i) => ({
        id: 30 + i,
        url: i % 2 ? old.endpoint : updated.endpoint,
      }));
      const limitedStart = performance.now();
      const responses = await Promise.all(
        offered.map((x) => send(x.url, limited, body(x.id)))
      );
      const limitedMs = performance.now() - limitedStart;
      const refused = offered.filter((_, i) => responses[i]!.status === 429);
      const accepted = offered.filter(
        (_, i) => responses[i]!.status === 200 && responses[i]!.recorded === "1"
      );
      expect([accepted.length, refused.length]).toEqual([2, 2]);
      const cutoff = read(live),
        cutoffSet = ids(cutoff),
        cutoffMs = Math.max(...cutoff.map((s) => s.receivedMs));
      const expected = [
        1,
        2,
        ...Array.from({ length: 16 }, (_, i) => 10 + i),
        ...accepted.map((x) => x.id),
      ];
      expect(cutoff.map((r) => r.spanId).sort()).toEqual(
        expected.map(spanId).sort()
      );
      const bundle = join(root, "cutoff.amcbackup");
      const checkpoint = performance.now();
      await createBackupAsync({ workspace: live, outFile: bundle });
      const backupMs = performance.now() - checkpoint;
      const drainStart = performance.now();
      await old.stop();
      await expect(send(old.endpoint, token, body(40))).rejects.toThrow();
      expect(await send(updated.endpoint, token, body(40))).toMatchObject({
        status: 200,
        recorded: "1",
      });
      const drainToAcknowledgedMs = performance.now() - drainStart;
      const recoverStart = performance.now(),
        result = await restoreBackup({
          workspace: live,
          backupFile: bundle,
          toDir: recovered,
          trust,
        });
      expect(result.trusted, result.warnings.join(" ")).toBe(true);
      expect(result.ledger.ok).toBe(true);
      expect(ids(read(recovered))).toEqual(cutoffSet);
      const restoreReadbackMs = performance.now() - recoverStart;
      const wait = Math.max(
        ...responses.filter((r) => r.status === 429).map((r) => Number(r.retry))
      );
      expect(wait).toBeGreaterThan(0);
      expect(wait).toBeLessThanOrEqual(60);
      await delay(
        Math.max(0, wait * 1000 + 350 - (performance.now() - limitedStart))
      );
      for (const x of refused)
        expect(await send(updated.endpoint, limited, body(x.id))).toMatchObject(
          { status: 200, recorded: "1" }
        );
      const firstOfferToAllQuotaRetriesMs = performance.now() - limitedStart;
      const final = read(live),
        latest = Math.max(...final.map((s) => s.receivedMs));
      expect(final.map((r) => r.spanId).sort()).toEqual(
        [...expected, 40, ...refused.map((x) => x.id)].map(spanId).sort()
      );
      expect(ids(read(seed))).toEqual(original);
      expect(
        ids(final.filter((r) => expected.map(spanId).includes(r.spanId)))
      ).toEqual(cutoffSet);
      expect(read(recovered)).toHaveLength(20);
      console.log(
        JSON.stringify({
          schema: "amc.receiver-transition-qualification/v1",
          versions: [previous, next],
          receiverSha256: receivers,
          dependencyLockSha256: lockHash,
          topology:
            "two Node receiver processes, one local SQLite copy, one loopback client",
          node: process.version,
          ambiguousCommittedRetry: { lostAcknowledgements: 1, duplicates: 1 },
          overlap: {
            concurrentRequests: 4,
            offered: 16,
            retained: 16,
            elapsedMs: round(overlapMs),
            observedSpansPerSecond: round(16000 / overlapMs),
          },
          rateLimit: {
            requestsPerMinute: 2,
            offered: 4,
            accepted: 2,
            refused: 2,
            elapsedMs: round(limitedMs),
            retryAfterSeconds: wait,
            retried: 2,
            firstOfferToAllQuotaRetriesMs: round(firstOfferToAllQuotaRetriesMs),
          },
          submittedSpansIncludingRetriesAndConnectionRefusal: 27,
          drainToAcknowledgedMs: round(drainToAcknowledgedMs),
          drainedConnectionRefusals: 1,
          acceptedAfterHandoff: 1,
          verifiedSnapshotRows: 20,
          latestIncludedReceiptMs: cutoffMs,
          cutoffIdentitySha256: sha256Hex(canonicalize(cutoffSet)),
          backupMs: round(backupMs),
          restoreAndVerifyMs: round(restoreReadbackMs),
          liveUnique: 23,
          recoveredUnique: 20,
          lostThroughCutoff: 0,
          postCutoff: 3,
          latestLiveReceiptMs: latest,
          liveMinusCutoffMs: latest - cutoffMs,
        })
      );
    } finally {
      if (proxy.listening) {
        proxy.closeAllConnections();
        await new Promise<void>((ok) => proxy.close(() => ok()));
      }
      await Promise.all(
        [...children].map(
          (child) =>
            new Promise<void>((ok) => {
              if (child.exitCode !== null || child.signalCode !== null)
                return ok();
              child.once("exit", () => ok());
              child.kill();
            })
        )
      );
      closeAllSqlitePools();
      for (const dir of [seed, live, recovered]) lockVault(dir);
      rmSync(root, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  },
  300000
);
