/**
 * Which certificates count. Where a company opens encrypted traffic to look at it, a request shows the company's own
 * certificate. AMC trusts what this computer trusts, as a browser does, and the file that NODE_EXTRA_CA_CERTS names. There is
 * no way to accept a single certificate by a click, and none to switch the check off.
 */
import { X509Certificate } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { request } from "node:https";
import tls, { type DetailedPeerCertificate, type TLSSocket } from "node:tls";
import { isThisComputer } from "./companyNetwork.js";

const MAX_FILE_BYTES = 1_048_576;
const ONE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
// Node 20 and early 22 have neither: there only the file counts, which Node reads itself at its start.
const store = tls as { getCACertificates?: (type: "default" | "system") => string[]; setDefaultCACertificates?: (certificates: string[]) => void };

interface Certificates { readonly certificates: string[]; readonly problem: string | null }
const without = (problem: string): Certificates => ({ certificates: [], problem });

/** The certificates in a text, and nothing else of it. */
export function certificatesIn(text: string): Certificates {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return without("This file holds a private key. AMC did not use it. Take the certificate of your company instead.");
  let certificates: string[];
  try { certificates = (text.match(ONE) ?? []).map((one) => new X509Certificate(one).toString().trim()); } catch { return without("AMC cannot read this certificate file."); }
  return certificates.length === 0 || text.length > MAX_FILE_BYTES ? without("This file holds no certificate.") : { certificates, problem: null };
}

/** A certificate file, read by AMC itself: Node only warns about a damaged one and goes on without it. */
function readCertificates(file: string): Certificates {
  try {
    const stat = statSync(file);
    return stat.isFile() && stat.size <= MAX_FILE_BYTES ? certificatesIn(readFileSync(file, "utf8")) : without("This file holds no certificate.");
  } catch { return without("AMC cannot read this certificate file."); }
}

/** The certificates that the shell names, for a request that brings a list of its own. */
export function namedCertificates(env: NodeJS.ProcessEnv = process.env): string[] {
  const file = env.NODE_EXTRA_CA_CERTS?.trim();
  return file ? readCertificates(file).certificates : [];
}

let trusted = false;
/** Everything this computer trusts counts from now on in this program, beside the usual public list. Read once. */
export function trustThisComputer(more: readonly string[] = []): void {
  if ((trusted && more.length === 0) || !store.getCACertificates || !store.setDefaultCACertificates) return;
  trusted = true;
  store.setDefaultCACertificates([...new Set([...store.getCACertificates("default"), ...store.getCACertificates("system"), ...more])]);
}

/** Asked wherever a request may leave this computer. Hooks ask this computer at every step, so nothing is read for them. */
export function trustFor(address: string): void {
  if (!trusted && URL.canParse(address) && !isThisComputer(new URL(address).hostname)) trustThisComputer();
}

const UNKNOWN = ["SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "DEPTH_ZERO_SELF_SIGNED_CERT"];

/** What a refused certificate means, in words. Null: the code says something else. The check comes before the first word of a request. */
export function certificateWords(code: unknown, host: string): { readonly kind: "CERTIFICATE_UNKNOWN" | "CERTIFICATE_ENDED" | "CERTIFICATE_OTHER"; readonly words: string } | null {
  if (code === "CERT_HAS_EXPIRED") return { kind: "CERTIFICATE_ENDED", words: `The certificate of ${host} has ended, so AMC does not connect. Nothing was sent. Check the date of this computer, or ask whoever looks after your network.` };
  if (code === "ERR_TLS_CERT_ALTNAME_INVALID") return { kind: "CERTIFICATE_OTHER", words: `The certificate that AMC got from ${host} belongs to another address, so AMC does not connect. Nothing was sent. Ask whoever looks after your network.` };
  if (!UNKNOWN.includes(String(code))) return null;
  const file = process.env.NODE_EXTRA_CA_CERTS?.trim(), unread = file ? readCertificates(file).problem !== null : false;
  return { kind: "CERTIFICATE_UNKNOWN", words: `This computer does not trust the certificate of ${host}. Nothing was sent. ${unread
    ? "AMC cannot read the certificate file that NODE_EXTRA_CA_CERTS names." : "If your company looks into encrypted traffic, name its certificate file in Settings, This computer."}` };
}

/** The name in a certificate, for a person. It is somebody else's text. */
export function plainName(of: { readonly O?: unknown; readonly CN?: unknown } | undefined): string {
  const plain = (value: unknown): string => String(value ?? "").replace(/[^\p{L}\p{N} .,&'()_-]/gu, "").trim().slice(0, 80);
  return plain(of?.O) || plain(of?.CN) || "somebody that AMC does not know";
}

/**
 * Does this chain lead to one of the usual public certificates? A server often sends one step more than a program needs,
 * signed by an old certificate that no list holds any more. So every step counts, and the signature decides, not the name.
 */
function leadsToPublic(chain: readonly X509Certificate[], roots: readonly string[] = tls.rootCertificates): boolean {
  const usual = roots.map((one) => new X509Certificate(one));
  return chain.some((one) => usual.some((root) => one.fingerprint256 === root.fingerprint256 || (one.checkIssued(root) && one.verify(root.publicKey))));
}

/**
 * Who stands between this computer and `host`: the name in the last certificate when the chain does not lead to one of the
 * usual public ones, else null. A usual request without words and without a key, so that it takes the same way as a chat.
 * Ask the rules of the workspace first (checkEgress).
 */
export function openedBy(address: string): Promise<string | null> {
  if (!address.startsWith("https:")) return Promise.resolve(null); // a program on this computer
  return new Promise((resolve, reject) => {
    const asked = request(address, { method: "HEAD", signal: AbortSignal.timeout(10_000) }, (response) => {
      let last: DetailedPeerCertificate = (response.socket as TLSSocket).getPeerCertificate(true);
      const chain = last.raw ? [new X509Certificate(last.raw)] : [];
      while (chain.length > 0 && chain.length < 10 && last.issuerCertificate && last.issuerCertificate !== last) {
        last = last.issuerCertificate;
        chain.push(new X509Certificate(last.raw));
      }
      response.destroy();
      if (chain.length === 0) reject(new Error("no certificate"));
      else resolve(leadsToPublic(chain) ? null : plainName(last.issuer));
    });
    asked.once("error", reject);
    asked.end();
  });
}
