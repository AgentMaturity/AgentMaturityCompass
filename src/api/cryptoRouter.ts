/**
 * cryptoRouter.ts — Cryptographic operations API routes.
 * Full parity with: amc notary *, amc cert *, amc transparency merkle *,
 *   amc receipts-chain, amc certify, amc sign (notary), amc pubkey (notary)
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { bodyJson, apiSuccess, apiError, queryParam } from './apiHelpers.js';
import { requestFile } from './requestFile.js';
import { containedPath } from '../utils/pathSafety.js';
import { KeyProviderError } from '../keys/provider.js';
import { KeyRevokedError } from '../keys/keyRevocations.js';

/** Over HTTP the notary routes use the server process's own notary folder; a request may not name one. */
export const NOTARY_DIR_REFUSED = 'notaryDir is not accepted over HTTP; the server uses its own notary folder';
/** The crypto notary attestation route attests the workspace the request was made to; a request may not name one. */
export const NOTARY_WORKSPACE_REFUSED = 'workspace is not accepted over HTTP; the route attests the workspace the request was made to';

/** Answers 400 when the request named a notary folder; the caller returns as soon as this is true. */
export function refuseNotaryDir(res: ServerResponse, named: boolean): boolean {
  if (!named) return false;
  apiError(res, 400, NOTARY_DIR_REFUSED);
  return true;
}

export async function handleCryptoRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd()
): Promise<boolean> {
  if (!pathname.startsWith('/api/v1/crypto')) return false;

  // ── Notary endpoints ──────────────────────────────────────────

  // GET /api/v1/crypto/notary/status — notary backend and log status
  if (pathname === '/api/v1/crypto/notary/status' && method === 'GET') {
    try {
      if (refuseNotaryDir(res, queryParam(req.url ?? '', 'notaryDir') !== undefined)) return true;
      const { notaryStatusCliAsync } = await import('../notary/notaryCli.js');
      const { notaryDir: _dir, configPath: _config, logPath: _log, ...status } = await notaryStatusCliAsync({});
      apiSuccess(res, status);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Notary status failed');
    }
    return true;
  }

  // GET /api/v1/crypto/notary/pubkey — notary public key and fingerprint
  if (pathname === '/api/v1/crypto/notary/pubkey' && method === 'GET') {
    try {
      if (refuseNotaryDir(res, queryParam(req.url ?? '', 'notaryDir') !== undefined)) return true;
      const { notaryPubkeyCliAsync } = await import('../notary/notaryCli.js');
      const { notaryDir: _dir, ...out } = await notaryPubkeyCliAsync({});
      apiSuccess(res, out);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Notary pubkey failed';
      if (message.startsWith('Notary key files missing.')) apiError(res, 404, 'There is no notary key here yet. Make one with: amc notary init', 'NOT_FOUND');
      else apiError(res, 500, message);
    }
    return true;
  }

  // POST /api/v1/crypto/notary/attest — generate signed attestation bundle
  if (pathname === '/api/v1/crypto/notary/attest' && method === 'POST') {
    try {
      const body = await bodyJson<{ outFile: string; notaryDir?: string; workspace?: string }>(req);
      if (refuseNotaryDir(res, body.notaryDir !== undefined)) return true;
      if (body.workspace !== undefined) { apiError(res, 400, NOTARY_WORKSPACE_REFUSED); return true; }
      if (!body.outFile) { apiError(res, 400, 'outFile required'); return true; }
      const { notaryAttestCliAsync } = await import('../notary/notaryCli.js');
      const out = await notaryAttestCliAsync({
        workspace,
        outFile: requestFile(workspace, body.outFile, 'write')
      });
      apiSuccess(res, out, 201);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Notary attest failed');
    }
    return true;
  }

  // POST /api/v1/crypto/notary/verify-attest — verify .amcattest bundle
  if (pathname === '/api/v1/crypto/notary/verify-attest' && method === 'POST') {
    try {
      const body = await bodyJson<{ file: string }>(req);
      if (!body.file) { apiError(res, 400, 'file required'); return true; }
      // P0-51: the server operator's trust context decides; a request cannot add pins or allow flags.
      const { loadTrustContext, requestTrustOverride } = await import('../trust/index.js');
      const refused = requestTrustOverride(body);
      if (refused) { apiError(res, 400, refused); return true; }
      const { notaryVerifyAttestCli } = await import('../notary/notaryCli.js');
      const result = notaryVerifyAttestCli(requestFile(workspace, body.file, 'check'), loadTrustContext());
      apiSuccess(res, result);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Notary verify-attest failed');
    }
    return true;
  }

  // POST /api/v1/crypto/notary/sign — sign a payload file using Notary
  if (pathname === '/api/v1/crypto/notary/sign' && method === 'POST') {
    try {
      const body = await bodyJson<{ kind: string; inFile: string; outFile: string; notaryDir?: string }>(req);
      if (refuseNotaryDir(res, body.notaryDir !== undefined)) return true;
      if (!body.kind || !body.inFile || !body.outFile) {
        apiError(res, 400, 'Required: kind, inFile, outFile');
        return true;
      }
      const { notarySignCliAsync } = await import('../notary/notaryCli.js');
      const out = await notarySignCliAsync({ ...body, inFile: requestFile(workspace, body.inFile, 'check'), outFile: requestFile(workspace, body.outFile, 'write') });
      apiSuccess(res, out, 201);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Notary sign failed');
    }
    return true;
  }

  // GET /api/v1/crypto/notary/log-verify — verify notary append-only log
  if (pathname === '/api/v1/crypto/notary/log-verify' && method === 'GET') {
    try {
      if (refuseNotaryDir(res, queryParam(req.url ?? '', 'notaryDir') !== undefined)) return true;
      const { notaryLogVerifyCli } = await import('../notary/notaryCli.js');
      const result = notaryLogVerifyCli({});
      apiSuccess(res, result);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Notary log-verify failed');
    }
    return true;
  }

  // ── Certificate endpoints ─────────────────────────────────────

  // POST /api/v1/crypto/cert/generate — generate trust certificate
  if (pathname === '/api/v1/crypto/cert/generate' && method === 'POST') {
    try {
      const body = await bodyJson<{ agentId: string; outputPath: string; validityDays?: number; preview?: boolean; noSign?: boolean }>(req);
      if (!body.agentId || !body.outputPath) {
        apiError(res, 400, 'Required: agentId, outputPath');
        return true;
      }
      const { generateTrustCertificateAsync } = await import('../cert/trustCertificate.js');
      const out = await generateTrustCertificateAsync({
        workspace,
        agentId: body.agentId,
        outputPath: requestFile(workspace, body.outputPath, 'write'),
        validityDays: body.validityDays,
        preview: body.preview === true || body.noSign === true
      });
      apiSuccess(res, {
        outputPath: out.outputPath,
        format: out.format,
        signatureStatus: out.signatureStatus,
        claimBoundary: out.envelope.claimBoundary ?? null,
        certId: out.envelope.payload.certificateId,
        score: out.envelope.payload.score,
        sidecarJsonPath: out.sidecarJsonPath
      }, 201);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Cert generate failed');
    }
    return true;
  }

  // POST /api/v1/crypto/cert/issue — issue signed certificate bundle
  if (pathname === '/api/v1/crypto/cert/issue' && method === 'POST') {
    try {
      const body = await bodyJson<{ runId: string; policyPath: string; outFile: string; agentId?: string }>(req);
      if (!body.runId || !body.policyPath || !body.outFile) {
        apiError(res, 400, 'Required: runId, policyPath, outFile');
        return true;
      }
      const { issueCertificate } = await import('../assurance/certificate.js');
      const out = await issueCertificate({
        workspace,
        runId: body.runId,
        policyPath: requestFile(workspace, body.policyPath, 'check'),
        outFile: requestFile(workspace, body.outFile, 'write'),
        agentId: body.agentId
      });
      apiSuccess(res, out, 201);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Cert issue failed');
    }
    return true;
  }

  // POST /api/v1/crypto/cert/verify — verify certificate bundle offline
  if (pathname === '/api/v1/crypto/cert/verify' && method === 'POST') {
    try {
      const body = await bodyJson<{ certFile: string; revocationFile?: string }>(req);
      if (!body.certFile) { apiError(res, 400, 'certFile required'); return true; }
      // P0-09: the server operator's trust context decides; a request cannot add pins or allow flags.
      const { loadTrustContext, requestTrustOverride } = await import('../trust/index.js');
      const refused = requestTrustOverride(body);
      if (refused) { apiError(res, 400, refused); return true; }
      const { verifyCertificate } = await import('../assurance/certificate.js');
      const result = await verifyCertificate({
        certFile: requestFile(workspace, body.certFile, 'check'),
        revocationFile: body.revocationFile ? requestFile(workspace, body.revocationFile, 'check') : undefined,
        trust: loadTrustContext()
      });
      apiSuccess(res, result);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Cert verify failed');
    }
    return true;
  }

  // POST /api/v1/crypto/cert/inspect — inspect certificate bundle contents
  if (pathname === '/api/v1/crypto/cert/inspect' && method === 'POST') {
    try {
      const body = await bodyJson<{ certFile: string }>(req);
      if (!body.certFile) { apiError(res, 400, 'certFile required'); return true; }
      const { inspectCertificate } = await import('../assurance/certificate.js');
      const out = inspectCertificate(requestFile(workspace, body.certFile, 'check'));
      apiSuccess(res, {
        certId: out.cert.certId,
        agentId: out.cert.agentId,
        issuedTs: out.cert.issuedTs,
        integrityIndex: out.cert.integrityIndex,
        trustLabel: out.cert.trustLabel,
        fileCount: out.fileCount
      });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Cert inspect failed');
    }
    return true;
  }

  // POST /api/v1/crypto/cert/revoke — create signed revocation file
  if (pathname === '/api/v1/crypto/cert/revoke' && method === 'POST') {
    try {
      const body = await bodyJson<{ certFile: string; reason: string; outFile: string }>(req);
      if (!body.certFile || !body.reason || !body.outFile) {
        apiError(res, 400, 'Required: certFile, reason, outFile');
        return true;
      }
      const { revokeCertificateAsync } = await import('../assurance/certificate.js');
      const out = await revokeCertificateAsync({
        workspace,
        certFile: requestFile(workspace, body.certFile, 'check'),
        reason: body.reason,
        outFile: requestFile(workspace, body.outFile, 'write')
      });
      apiSuccess(res, out, 201);
    } catch (err) {
      if (err instanceof KeyProviderError) apiError(res, err.status, err.message);
      else if (err instanceof KeyRevokedError) apiError(res, 409, 'A4_KEY_REVOKED: the revocation-list key was revoked');
      else if (err instanceof Error && /vault locked/i.test(err.message)) apiError(res, 423, 'A4_VAULT_LOCKED: unlock the vault to revoke a certificate');
      else apiError(res, 500, err instanceof Error ? err.message : 'Cert revoke failed');
    }
    return true;
  }

  // POST /api/v1/crypto/cert/verify-revocation — verify revocation file
  if (pathname === '/api/v1/crypto/cert/verify-revocation' && method === 'POST') {
    try {
      const body = await bodyJson<{ file: string }>(req);
      if (!body.file) { apiError(res, 400, 'file required'); return true; }
      const { loadTrustContext, requestTrustOverride } = await import('../trust/index.js');
      const refused = requestTrustOverride(body);
      if (refused) { apiError(res, 400, refused); return true; }
      const { verifyRevocation } = await import('../assurance/certificate.js');
      const result = verifyRevocation(requestFile(workspace, body.file, 'check'), loadTrustContext());
      apiSuccess(res, result);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Cert verify-revocation failed');
    }
    return true;
  }

  // ── Transparency Merkle endpoints ─────────────────────────────

  // POST /api/v1/crypto/merkle/rebuild — rebuild Merkle leaves/roots
  if (pathname === '/api/v1/crypto/merkle/rebuild' && method === 'POST') {
    try {
      const { transparencyMerkleRebuildCli } = await import('../transparency/transparencyMerkleCli.js');
      const out = transparencyMerkleRebuildCli(workspace);
      apiSuccess(res, out);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Merkle rebuild failed');
    }
    return true;
  }

  // GET /api/v1/crypto/merkle/root — current Merkle root and history
  if (pathname === '/api/v1/crypto/merkle/root' && method === 'GET') {
    try {
      const { transparencyMerkleRootCli } = await import('../transparency/transparencyMerkleCli.js');
      const out = transparencyMerkleRootCli(workspace);
      apiSuccess(res, out);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Merkle root failed');
    }
    return true;
  }

  // POST /api/v1/crypto/merkle/prove — export signed inclusion proof
  if (pathname === '/api/v1/crypto/merkle/prove' && method === 'POST') {
    try {
      const body = await bodyJson<{ entryHash: string; outFile: string }>(req);
      if (!body.entryHash || !body.outFile) {
        apiError(res, 400, 'Required: entryHash, outFile');
        return true;
      }
      // P0-51: prove writes only under .amc/transparency/proofs/, where verify-proof reads; outFile resolves against the workspace.
      let outFile: string;
      try {
        outFile = containedPath(resolve(workspace, '.amc', 'transparency', 'proofs'), 'the proofs directory', resolve(workspace, body.outFile));
      } catch {
        apiError(res, 400, 'outFile must lie under .amc/transparency/proofs/');
        return true;
      }
      const { transparencyMerkleProofCli } = await import('../transparency/transparencyMerkleCli.js');
      const out = transparencyMerkleProofCli({ workspace, entryHash: body.entryHash, outFile });
      apiSuccess(res, out, 201);
    } catch {
      // P0-51: a fixed message; mkdir and tar errors name server paths.
      apiError(res, 500, 'Merkle prove failed');
    }
    return true;
  }

  // POST /api/v1/crypto/merkle/verify-proof — verify signed inclusion proof
  if (pathname === '/api/v1/crypto/merkle/verify-proof' && method === 'POST') {
    try {
      const body = await bodyJson<{ file: string }>(req);
      if (!body.file) { apiError(res, 400, 'file required'); return true; }
      // P0-51: the server operator's trust context decides; a request cannot add pins or allow flags.
      const { loadTrustContext, requestTrustOverride } = await import('../trust/index.js');
      const refused = requestTrustOverride(body);
      if (refused) { apiError(res, 400, refused); return true; }
      // P0-51: only a bundle under .amc/transparency/proofs/ is read; anything else verifies as UNREADABLE.
      const { verifyWorkspaceProofBundle } = await import('../transparency/transparencyMerkleCli.js');
      apiSuccess(res, verifyWorkspaceProofBundle(workspace, body.file, loadTrustContext()));
    } catch {
      apiError(res, 500, 'Merkle verify-proof failed');
    }
    return true;
  }

  // ── Receipts chain endpoint ───────────────────────────────────

  // GET /api/v1/crypto/receipts-chain/:receiptId — delegation chain for a receipt
  if (pathname.startsWith('/api/v1/crypto/receipts-chain/') && method === 'GET') {
    try {
      const receiptId = pathname.slice('/api/v1/crypto/receipts-chain/'.length);
      if (!receiptId) { apiError(res, 400, 'receiptId required in path'); return true; }
      const { verifyDelegationChain } = await import('../receipts/receiptChain.js');
      const { getPublicKeyHistory } = await import('../crypto/keys.js');
      let publicKeys: string[] = [];
      try {
        const { getPurposeKeyHistory } = await import('../keys/signingKeys.js');
        publicKeys = [...getPurposeKeyHistory(workspace, 'receipt'), ...getPublicKeyHistory(workspace, 'monitor')];
      } catch { /* no keys available */ }
      const result = verifyDelegationChain(receiptId, publicKeys, workspace);
      apiSuccess(res, result);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Receipts chain failed');
    }
    return true;
  }

  return false;
}
