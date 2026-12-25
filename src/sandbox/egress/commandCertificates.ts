import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { rootCertificates } from "node:tls";
import { namedCertificates } from "../../net/certificates.js";

/**
 * The certificates for the programs of a confined command, when the person or the company names a file of their own.
 * Most of these names replace the usual list instead of adding to it, so one file holds both. It lies in the launcher's
 * folder, where the command can read it and not change it. On a Mac, Apple's curl and Go do not read such a file.
 */
const NAMES = ["NODE_EXTRA_CA_CERTS", "GIT_SSL_CAINFO", "REQUESTS_CA_BUNDLE", "PIP_CERT", "CURL_CA_BUNDLE", "SSL_CERT_FILE"];

/** Writes the file into `directory`; `seenAs` is where the command finds that folder. Nothing without a named certificate. */
export function commandCertificates(directory: string, seenAs = directory): Record<string, string> {
  const company = namedCertificates();
  if (company.length === 0) return {};
  writeFileSync(join(directory, "certificates.pem"), `${[...rootCertificates, ...company].join("\n")}\n`, { flag: "wx", mode: 0o400 });
  return Object.fromEntries(NAMES.map((name) => [name, join(seenAs, "certificates.pem")]));
}
