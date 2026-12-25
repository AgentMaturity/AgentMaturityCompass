#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { isEntrypoint } from "./lib/entrypoint.mjs";

// One reviewed transition only. Both r230 manifests were compared in full and
// differ only in amcVersion. The file hash includes all recruitment and sign-off
// fields, which the signed protocol digest intentionally excludes.
const initialStudy = "1d8653e784dafd2ed14cb1cf0be501432a1d6706c7dd87485e298a1650222970";
const candidate = "ae02532e920668fa4ebef52346c11ad9eaea9ec91b02b3e055b635d664e68a31";

export function pendingStudyVersion(protocol, guide, manifest) {
  const study = JSON.parse(protocol);
  const pin = study.methodologySnapshot.manifestSha256;
  const row = "| Manifest SHA-256 | `" + pin + "` |";
  if (guide.split(row).length !== 2) throw new Error("The study guide and preregistration must agree.");
  if (pin === manifest.hash) return { protocol, guide };

  const digest = createHash("sha256").update(protocol.replaceAll("\r\n", "\n")).digest("hex");
  if (manifest.amcVersion !== "2.0.0" || manifest.hash !== candidate || digest !== initialStudy ||
      study.status !== "preregistered_awaiting_signoff" || study.statisticianSignOff.status !== "pending") {
    throw new Error("The study or scoring method changed. Review the snapshot before preparing a release.");
  }
  return { protocol: protocol.replace(pin, candidate), guide: guide.replace(row, row.replace(pin, candidate)) };
}

if (isEntrypoint(import.meta.url)) {
  const { getPublicMethodologyManifest } = await import("../dist/methodology/publicMethodology.js");
  const { validateValidityPreregistration } = await import("../dist/score/validityPreregistration.js");
  const file = "spec/validity/preregistration-v1.json";
  const doc = "docs/VALIDITY_STUDY_PREREGISTRATION.md";
  const before = readFileSync(file, "utf8");
  const next = pendingStudyVersion(before, readFileSync(doc, "utf8"), getPublicMethodologyManifest());
  const validation = validateValidityPreregistration(JSON.parse(next.protocol));
  if (!validation.ok) throw new Error(validation.errors.join("\n"));
  if (next.protocol !== before) {
    writeFileSync(doc, next.guide);
    writeFileSync(file, next.protocol);
    console.log("Updated the pending study to the 2.0.0 package fingerprint. Independent sign-off remains pending.");
  }
}
