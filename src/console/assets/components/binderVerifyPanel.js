import { esc } from "../pageKit.js";

export function renderBinderVerifyPanel(verify) {
  if (!verify) return "";
  const report = verify.report;
  const integrity = report?.integrity?.status;
  const issuer = report?.issuerAdmission?.status;
  const label = status => status === "pass" ? "Passed" : status === "fail" ? "Failed" : "Not checked";
  const explanation = integrity === "fail" ? "Do not rely on this file. Its contents or signature failed verification."
    : integrity !== "pass" ? "AMC could not check the contents."
    : issuer !== "pass" ? "The contents match the signature. Check the signing key with the issuer through a separate trusted channel before relying on it."
    : verify.ok ? "The signature and contents match this verifier’s trust settings. That check does not establish whether an agent’s answer was correct or safe."
    : "The file did not pass every check. Review the verification details before relying on it.";
  return `<section class="card">
    <h3>Verification</h3><p>${explanation}</p>
    <p>File integrity · ${label(integrity)}</p>
    <p>Trust in the signing key · ${label(issuer)}</p>
    <details><summary>Verification details</summary>
      <p>File SHA-256 <code>${esc(verify.fileSha256)}</code></p>
      <pre class="scroll">${esc(JSON.stringify(report || verify.errors || [], null, 2))}</pre>
    </details></section>`;
}
