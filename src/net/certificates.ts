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

/** A certificate file, read by AMC itself: Node only warns about a damaged one and goes on without it. */
export function readCertificates(file: string): { readonly certificates: string[]; readonly problem: string | null } {
  const refused = (problem: string) => ({ certificates: [], problem });
  try {
    if (!statSync(file).isFile() || statSync(file).size > MAX_FILE_BYTES) return refused("This file holds no certificate.");
    const text = readFileSync(file, "utf8");
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return refused("This file holds a private key. AMC did not use it. Take the certificate of your company instead.");
    const certificates = text.match(ONE) ?? [];
    for (const one of certificates) new X509Certificate(one);
    return certificates.length === 0 ? refused("This file holds no certificate.") : { certificates, problem: null };
  } catch { return refused("AMC cannot read this certificate file."); }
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

/** A name out of a certificate is somebody else's text. */
const plain = (value: unknown): string => String(value ?? "").replace(/[^\p{L}\p{N} .,&'()_-]/gu, "").trim().slice(0, 80);

/**
 * Who stands between this computer and `host`: the name in the last certificate when it is not one of the usual public ones,
 * else null. A usual request without words and without a key, so that it takes the same way as a chat. Ask the rules of the
 * workspace first (checkEgress).
 */
export function openedBy(host: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const asked = request({ host, method: "HEAD", path: "/", signal: AbortSignal.timeout(10_000) }, (response) => {
      let last: DetailedPeerCertificate = (response.socket as TLSSocket).getPeerCertificate(true);
      for (let depth = 0; depth < 10 && last.issuerCertificate && last.issuerCertificate !== last; depth++) last = last.issuerCertificate;
      response.destroy();
      if (!last.raw) return reject(new Error("no certificate"));
      const { subject, issuer, fingerprint256 } = new X509Certificate(last.raw);
      const usual = tls.rootCertificates.map((one) => new X509Certificate(one));
      if (usual.some((one) => one.fingerprint256 === fingerprint256 || (subject !== issuer && one.subject === issuer))) return resolve(null);
      resolve(plain(last.issuer?.O) || plain(last.issuer?.CN) || "somebody that AMC does not know");
    });
    asked.once("error", reject);
    asked.end();
  });
}
