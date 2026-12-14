import { execFileSync } from "node:child_process";
import { createHash, verify } from "node:crypto";
import Database from "better-sqlite3";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { afterEach, expect, vi } from "vitest";
import { getPublicKeyPem } from "../../src/crypto/keys.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { anchorCheckpoints, checkpointLedger, readCheckpointChain } from "../../src/time/checkpoint.js";
import { anchorReceiptPath, checkpointNotePath, type AnchorReceiptV1 } from "../../src/transparency/anchors/anchor.js";
import { publicAnchorStatus } from "../../src/transparency/anchors/anchorStatus.js";
import { signNote } from "../../src/transparency/checkpointNote.js";
import { appendTransparencyEntry } from "../../src/transparency/logChain.js";
import { exportTransparencyProofBundle, type verifyTransparencyProofBundle } from "../../src/transparency/merkleIndexStore.js";
import { loadTrustContext } from "../../src/trust/trustContext.js";
import type { TrustList } from "../../src/trust/trustList.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { verifyAll } from "../../src/verify/verifyAll.js";
import { initWorkspace, signAmcConfig } from "../../src/workspace.js";
import { ANCHOR_ID, optionalTsaTest, POLICY, withGrantFixture } from "../time/tsaTestFixture.js";
import { rawSignature, testKey, trustList } from "../trust/trustFixtures.js";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const origin = "fixture-log.invalid";
const asB64 = (hex: string) => Buffer.from(hex, "hex").toString("base64");
const parse = <T>(path: string) => JSON.parse(readFileSync(path, "utf8")) as T;
const optionalAnchorTest = optionalTsaTest(["PUBLIC-ANCHOR-LIFECYCLE"]);

afterEach(() => vi.unstubAllEnvs());

optionalAnchorTest("anchors only the covered prefix and verifies the receipt and proof offline", async () => {
  await withGrantFixture("PUBLIC-ANCHOR-LIFECYCLE", "/anchor", async tsa => {
    const log = testKey(), authority = testKey();
    const requests: Array<{ method: string | undefined; path: string | undefined; contentType: string | undefined }> = [];
    let buildReply: ((body: Buffer) => string) | undefined;
    const server = createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks);
        requests.push({ method: req.method, path: req.url, contentType: req.headers["content-type"] });
        if (req.method !== "POST" || req.url !== "/api/v2/log/entries" || !buildReply) {
          res.writeHead(404).end();
          return;
        }
        const reply = buildReply(body);
        res.writeHead(201, { "content-type": "application/json" }).end(reply);
      } catch {
        res.writeHead(500).end();
      }
    });
    const { workspace } = tsa;
    vi.stubEnv("AMC_HOME", tsa.home);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "owned-public-anchor-fixture");
    vi.stubEnv("AMC_NO_SIGN", undefined);
    vi.stubEnv("AMC_SESSION_STORE", "sqlite");
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const bound = server.address();
      if (!bound || typeof bound === "string" || bound.address !== "127.0.0.1") throw new Error("expected a loopback log");
      const logUrl = `http://127.0.0.1:${bound.port}`;
      initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
      const ledger = openLedger(workspace);
      try {
        ledger.startSession({ sessionId: "p126-source", runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
        ledger.appendEvidence({ sessionId: "p126-source", runtime: "unknown", eventType: "audit", meta: {} });
        ledger.sealSession("p126-source");
      } finally { ledger.close(); }

      const consumer = mkdtempSync(join(tsa.home, "offline-"));
      const auditorFile = join(consumer, "auditor.pub");
      writeFileSync(auditorFile, getPublicKeyPem(workspace, "auditor"));
      const now = Date.now();
      const list = trustList([], { listId: "p126-fixture", issuedAt: new Date(now - 60_000).toISOString(),
        expiresAt: new Date(now + 86_400_000).toISOString(), timestampAuthorities: [tsa.anchor],
        transparencyLogs: [{ logId: "fixture", name: "Loopback fixture", origin, publicKeyPem: log.publicKeyPem }] });
      const signList = (id: string, overrides: Partial<TrustList> = {}) => {
        const policy = { ...list, ...overrides, listId: id };
        const path = join(consumer, `${id}.json`);
        writeFileSync(path, JSON.stringify({ list: policy, signatures: [rawSignature(policy, authority)] }));
        return path;
      };
      const trustedList = signList(list.listId);
      const trust = loadTrustContext({ trustLists: [trustedList], trustRoots: [authority.keyId],
        expectMonitor: sha256Hex(getPublicKeyPem(workspace, "monitor")), pubkey: { path: auditorFile, purposes: ["artifact-seal"] } });
      const configPath = join(workspace, ".amc", "amc.config.yaml");
      const config = YAML.parse(readFileSync(configPath, "utf8"));
      config.time = { required: true, tsa: [{ name: "fixture-tsa", url: tsa.url("/anchor"), anchorIds: [ANCHOR_ID], reqPolicy: POLICY }] };
      config.transparency = { anchorEvery: "checkpoint", anchors: [{ name: "fixture", backend: "rekor-v2", url: logUrl, logIds: ["fixture"] }] };
      writeFileSync(configPath, YAML.stringify(config));
      signAmcConfig(workspace);

      const append = (id: string) => appendTransparencyEntry({ workspace, agentId: "default", type: "BOM_SIGNED",
        artifact: { kind: "bom", id, sha256: sha256Hex(id) } }).hash;
      const exportProof = (name: string, entryHash: string) =>
        exportTransparencyProofBundle({ workspace, entryHash, outFile: join(consumer, `${name}.amcproof`) }).outFile;
      const before = append("covered");
      const checkpoint = await checkpointLedger(workspace, trust);
      expect(checkpoint.status).toBe("timestamped");
      const checkpointDigest = readCheckpointChain(workspace, trust)[0]!.sha256;
      const checkpointTime = await tsa.verifyReply("/anchor", checkpointDigest, 0);
      const noReceipt = exportProof("no-receipt", before);
      const notePath = checkpointNotePath(workspace, checkpoint.sequence);
      type Reply = {
        logIndex: string; kindVersion: { kind: string; version: string }; canonicalizedBody: string;
        inclusionProof: { logIndex: string; treeSize: string; rootHash: string; hashes: string[]; checkpoint: { envelope: string } };
      };
      let response: Reply | undefined;
      let signedText: string | undefined;
      buildReply = bytes => {
        expect(tsa.requests.map(request => request.path)).toEqual(["/anchor", "/anchor"]);
        const { hashedRekordRequestV002: request } = JSON.parse(bytes.toString("utf8"));
        const note = readFileSync(notePath);
        expect(request.digest).toBe(asB64(sha256Hex(note)));
        expect(request.signature.verifier.keyDetails).toBe("PKIX_ECDSA_P256_SHA_256");
        expect(verify("sha256", note, { key: Buffer.from(request.signature.verifier.publicKey.rawBytes, "base64"), format: "der", type: "spki" },
          Buffer.from(request.signature.content, "base64"))).toBe(true);
        const body = Buffer.from(JSON.stringify({ apiVersion: "0.0.2", kind: "hashedrekord",
          spec: { hashedRekordV002: { data: { algorithm: "SHA2_256", digest: request.digest } } } }));
        const leaf = (data: Buffer) => createHash("sha256").update(Buffer.from([0])).update(data).digest();
        const sibling = leaf(Buffer.from("earlier fixture log entry"));
        const root = createHash("sha256").update(Buffer.from([1])).update(sibling).update(leaf(body)).digest("base64");
        signedText = `${origin}\n2\n${root}\n`;
        response = { logIndex: "1", kindVersion: { kind: "hashedrekord", version: "0.0.2" }, canonicalizedBody: body.toString("base64"),
          inclusionProof: { logIndex: "1", treeSize: "2", rootHash: root, hashes: [sibling.toString("base64")],
            checkpoint: { envelope: signNote(signedText, origin, log.privateKeyPem) } } };
        return JSON.stringify(response);
      };
      expect(await anchorCheckpoints(workspace, trust)).toEqual([
        { anchor: "fixture", sequence: 1, status: "anchored", detail: expect.stringContaining("holds the checkpoint at index 1 of 2") }
      ]);
      expect(requests.map(({ method, path, contentType }) => ({ method, path, contentType }))).toEqual([
        { method: "POST", path: "/api/v2/log/entries", contentType: "application/json" }
      ]);
      const receipt = parse<AnchorReceiptV1>(anchorReceiptPath(workspace, checkpoint.sequence, "fixture"));
      expect(receipt.responseB64).toBe(Buffer.from(JSON.stringify(response)).toString("base64"));
      const noteDigest = sha256Hex(readFileSync(notePath));
      const verifiedTime = await tsa.verifyReply("/anchor", noteDigest, 1);
      expect(receipt.timestampTokenB64).toBe(verifiedTime.tokenDerB64);
      expect(receipt.checkpointSha256).toBe(noteDigest);
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));

      const later = append("uncovered");
      expect(await checkpointLedger(workspace, trust)).toMatchObject({ sequence: 2, status: "timestamped" });
      const covered = exportProof("covered", before), uncovered = exportProof("uncovered", later);
      const checks: Array<{ case: string; exit: number; result: ReturnType<typeof verifyTransparencyProofBundle> }> = [];
      const verifyProof = (label: string, archive: string, exit: number, status: string, detail: string, listPath = trustedList) => {
        const args = [cli, "transparency", "merkle", "verify-proof", archive, "--json", "--pubkey", auditorFile,
          "--trust-list", listPath, "--trust-root", authority.keyId];
        let stdout: string;
        let actual = 0;
        try {
          stdout = execFileSync(process.execPath, args, { cwd: consumer, env: { ...process.env, AMC_HOME: join(consumer, "home") },
            encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
        } catch (error) {
          const failure = error as { status: number | null; stdout: string };
          if (typeof failure.status !== "number") throw error;
          actual = failure.status;
          stdout = failure.stdout;
        }
        const result = JSON.parse(stdout) as ReturnType<typeof verifyTransparencyProofBundle>;
        expect(actual, label).toBe(exit);
        expect(result.ok, label).toBe(exit === 0);
        expect(result.report.anchoring.public, label).toMatchObject({ status, detail: expect.stringContaining(detail) });
        checks.push({ case: label, exit: actual, result });
      };
      const change = (label: string, edit: (dir: string) => void) => {
        const dir = mkdtempSync(join(consumer, "control-"));
        execFileSync("tar", ["-xzf", covered, "-C", dir]);
        edit(dir);
        const out = join(consumer, `${label}.amcproof`);
        execFileSync("tar", ["-czf", out, "-C", dir, "."]);
        return out;
      };
      const changeReceipt = (label: string, edit: (draft: AnchorReceiptV1, reply: Reply) => void) => change(label, dir => {
        const path = join(dir, "anchor.receipt.json");
        const draft = parse<AnchorReceiptV1>(path), reply = structuredClone(response!);
        edit(draft, reply);
        draft.responseB64 = Buffer.from(JSON.stringify(reply)).toString("base64");
        writeFileSync(path, JSON.stringify(draft));
      });
      verifyProof("covered", covered, 0, "anchored", `genTime ${verifiedTime.genTime}`);
      verifyProof("no-receipt", noReceipt, 0, "not-anchored", "no public anchor");
      verifyProof("uncovered", uncovered, 0, "not-anchored", "newer than the anchored tree");
      verifyProof("inclusion", changeReceipt("inclusion", (_draft, reply) => {
        reply.inclusionProof.hashes[0] = asB64(sha256Hex("changed sibling"));
      }), 1, "invalid", "inclusion proof does not verify");
      verifyProof("consistency", change("consistency", dir => {
        const path = join(dir, "anchor.consistency.json");
        const proof = parse<{ hashes: string[] }>(path);
        expect(proof.hashes.length).toBeGreaterThan(0);
        proof.hashes[0] = sha256Hex("changed consistency hash");
        writeFileSync(path, JSON.stringify(proof));
      }), 1, "invalid", "does not extend the anchored tree");
      verifyProof("log-origin", changeReceipt("log-origin", (_draft, reply) => {
        const other = "other-log.invalid";
        reply.inclusionProof.checkpoint.envelope = signNote(signedText!.replace(origin, other), other, log.privateKeyPem);
      }), 0, "not-anchored", "other-log.invalid is not pinned");
      verifyProof("log-signature", changeReceipt("log-signature", (_draft, reply) => {
        reply.inclusionProof.checkpoint.envelope = signNote(signedText!, origin, testKey().privateKeyPem);
      }), 1, "invalid", "no valid signature by the pinned key");
      verifyProof("missing-time", changeReceipt("missing-time", draft => { draft.timestampTokenB64 = null; }),
        0, "not-anchored", "carries no RFC 3161 token");
      verifyProof("wrong-time-imprint", changeReceipt("wrong-time-imprint", draft => { draft.timestampTokenB64 = checkpointTime.tokenDerB64; }),
        1, "invalid", "TST_IMPRINT_MISMATCH");
      verifyProof("unpinned-time", covered, 0, "not-anchored", "TST_UNTRUSTED_TSA",
        signList("p126-unpinned-time", { timestampAuthorities: [] }));
      verifyProof("revoked-time", covered, 1, "invalid", "TST_TSA_REVOKED", signList("p126-revoked-time", {
        timestampRevocations: { issuedAt: new Date(now).toISOString(), nextUpdate: new Date(now + 86_400_000).toISOString(),
          certificates: [{ certSha256: verifiedTime.tsa.certSha256, revokedAt: new Date(now - 60_000).toISOString(), revocationReason: "key-compromise" }] }
      }));
      // T-107: the workspace's own anchor state, read offline from the stored files: the newest receipt covers checkpoint 1.
      expect(publicAnchorStatus(workspace, trust)).toMatchObject({ status: "anchored", sequence: 1, log: "fixture" });
      // The same verifying receipt stored under a name transparency.anchors does not hold is never read as anchored there.
      const unlisted = anchorReceiptPath(workspace, checkpoint.sequence, "a-unlisted");
      copyFileSync(anchorReceiptPath(workspace, checkpoint.sequence, "fixture"), unlisted);
      expect(publicAnchorStatus(workspace, trust)).toMatchObject({ status: "unanchored", reason: "not-verified",
        detail: expect.stringContaining("a-unlisted is not a public log configured in transparency.anchors") });
      unlinkSync(unlisted);
      const anchorCheck = async (context: typeof trust) => (await verifyAll({ workspace, trust: context })).checks.find(check => check.id === "public-anchor");
      expect(await anchorCheck(trust)).toEqual({ id: "public-anchor", status: "PASS", critical: false,
        details: ["Public log anchor: verified, covers checkpoint 1 in fixture", expect.stringContaining("holds the checkpoint at index 1 of 2")] });
      const unpinnedLog = loadTrustContext({ trustLists: [signList("t107-unpinned-log", { transparencyLogs: [] })], trustRoots: [authority.keyId],
        expectMonitor: sha256Hex(getPublicKeyPem(workspace, "monitor")), pubkey: { path: auditorFile, purposes: ["artifact-seal"] } });
      expect(publicAnchorStatus(workspace, unpinnedLog)).toMatchObject({ status: "unanchored", reason: "not-verified" });
      expect(await anchorCheck(unpinnedLog)).toMatchObject({ status: "WARN", details: [expect.stringMatching(/^Public log anchor: not verified \(unanchored\): /)] });
      // The ledger cut below the anchored checkpoint's head, with the checkpoint, note and receipt left in place: the
      // receipt still verifies, and the anchor is never read as verified over a ledger that does not hold what it names.
      const cut = join(consumer, "cut-copy");
      cpSync(workspace, cut, { recursive: true });
      const cutDb = new Database(join(cut, ".amc", "evidence.sqlite"));
      try {
        cutDb.exec("DROP TRIGGER IF EXISTS no_delete_evidence");
        cutDb.prepare("DELETE FROM evidence_events WHERE rowid >= (SELECT rowid FROM evidence_events WHERE event_hash = ?)")
          .run(readCheckpointChain(workspace, trust)[0]!.checkpoint.ledger.headEventHash);
      } finally { cutDb.close(); }
      expect(publicAnchorStatus(cut, trust)).toEqual({ status: "invalid", detail: "the ledger no longer holds the head of anchored checkpoint 1" });
      expect((await verifyAll({ workspace: cut, trust })).checks.find(check => check.id === "public-anchor")).toEqual({ id: "public-anchor", status: "FAIL",
        critical: false, details: ["Public log anchor: INVALID (the ledger no longer holds the head of anchored checkpoint 1)"] });
      // Rows removed after the newest signed checkpoint's head (checkpoint 2, which no anchor covers): nothing the workspace
      // holds covers them, so the anchor of checkpoint 1 still reads verified, and the verify commands say up to which
      // event that anchor reaches, how many events follow it, and that the end is unproven.
      const trimmed = join(consumer, "trimmed-copy");
      cpSync(workspace, trimmed, { recursive: true });
      const trimmedDb = new Database(join(trimmed, ".amc", "evidence.sqlite"));
      try {
        for (const trigger of ["no_delete_evidence", "no_delete_sessions"]) trimmedDb.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
        trimmedDb.prepare("DELETE FROM evidence_events WHERE rowid > (SELECT rowid FROM evidence_events WHERE event_hash = ?)")
          .run(readCheckpointChain(workspace, trust).at(-1)!.checkpoint.ledger.headEventHash);
        trimmedDb.exec("DELETE FROM sessions WHERE session_id NOT IN (SELECT session_id FROM evidence_events)");
      } finally { trimmedDb.close(); }
      const trimmedReport = await verifyAll({ workspace: trimmed, trust, sessionQuarantine: true });
      const END = /^Evidence end: the newest public log anchor this workspace holds covers signed ledger checkpoint 1 in fixture, up to event (\d+) of (\d+)\. The available receipts do not cover the (\d+) later events?\. The evidence end remains unproven\.$/;
      expect(trimmedReport.checks.find(check => check.id === "ledger-hash-chain")).toMatchObject({ status: "PASS" });
      expect(trimmedReport.checkpointNotes).toEqual([expect.stringMatching(END)]);
      const [, coveredUpTo, held, following] = END.exec(trimmedReport.checkpointNotes![0]!)!.map(Number);
      expect(coveredUpTo).toBeLessThan(held!);
      expect(following).toBe(held! - coveredUpTo!);
      expect(trimmedReport.checks.find(check => check.id === "public-anchor")).toEqual({ id: "public-anchor", status: "PASS", critical: false,
        details: ["Public log anchor: verified, covers checkpoint 1 in fixture", expect.stringContaining("holds the checkpoint at index 1 of 2"), expect.stringMatching(END)] });
      const storedReceipt = anchorReceiptPath(workspace, checkpoint.sequence, "fixture");
      const tampered = structuredClone(response!);
      tampered.inclusionProof.hashes[0] = asB64(sha256Hex("changed sibling"));
      writeFileSync(storedReceipt, JSON.stringify({ ...parse<AnchorReceiptV1>(storedReceipt), responseB64: Buffer.from(JSON.stringify(tampered)).toString("base64") }));
      expect(publicAnchorStatus(workspace, trust)).toMatchObject({ status: "invalid", detail: expect.stringContaining("inclusion proof does not verify") });
      expect(await anchorCheck(trust)).toMatchObject({ status: "FAIL", critical: false,
        details: [expect.stringMatching(/^Public log anchor: INVALID \(.*inclusion proof does not verify.*\)$/)] });
      expect(requests).toHaveLength(1);
      expect(tsa.requests.map(request => request.path)).toEqual(["/anchor", "/anchor", "/anchor"]);
      if (process.env.AMC_P126_KEEP_FIXTURE === "1") writeFileSync(join(workspace, "public-anchor-evidence.json"), JSON.stringify({ noteDigest, checkpointDigest,
        genTime: verifiedTime.genTime, queryBoundOpenSslVerified: true, logPosts: requests.length, tsaPosts: tsa.requests.length,
        reports: checks }, null, 2));
    } finally {
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      lockVault(workspace);
    }
  });
}, 180_000);
