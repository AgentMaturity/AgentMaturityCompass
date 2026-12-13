import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [output] = process.argv.slice(2);
assert(output && process.argv.length === 3, "Usage: node scripts/qualify-oscal.mjs <new-output-directory>");
const out = resolve(output);
const scratch = mkdtempSync(join(tmpdir(), "amc-g14-"));
const workspace = join(scratch, "workspace");
const url = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const namespace = "https://agentmaturity.co/spec/oscal/v0";
const props = (doc, name) => (doc.props ?? []).filter((p) => p.ns === namespace && p.name === name).map((p) => p.value);
const sorted = (ids) => [...new Set(ids)].sort();

try {
  for (const key of Object.keys(process.env)) if (key.startsWith("AMC_")) delete process.env[key];
  Object.assign(process.env, {
    HOME: scratch, USERPROFILE: scratch, AMC_HOME: join(scratch, "amc-home"),
    AMC_VAULT_PASSPHRASE: randomBytes(32).toString("hex"), NO_COLOR: "1"
  });
  mkdirSync(workspace);
  const { initWorkspace } = await import(url("dist/workspace.js"));
  const { compileCatalogPlan } = await import(url("dist/catalog/catalogCli.js"));
  const { loadAdmittedCatalog } = await import(url("dist/catalog/admission/gate.js"));
  const { evaluateControl } = await import(url("dist/catalog/evidence/evaluate.js"));
  const { writeSignedControlResults } = await import(url("dist/catalog/evidence/signedResults.js"));
  const { lockVault } = await import(url("dist/vault/vault.js"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const fixture = url("tests/fixtures/catalog/compiler/finance-ops-us.profile.json");
  const { plan } = compileCatalogPlan(workspace, { profile: fileURLToPath(fixture), out: "plan" });
  const catalog = loadAdmittedCatalog();
  const applicable = plan.requirements.filter((r) => r.applicability === "applicable").map((r) => r.controlId);
  const activeProducers = new Set(catalog.producers.filter((p) => p.status === "available").map((p) => p.id));
  const control = applicable.map((id) => catalog.controls.get(id)).find((c) => c.evidence.some(
    (e) => activeProducers.has(e.producer) && (e.sampling.minItems ?? 1) > 0));
  assert(control, "Expected an applicable control that requires evidence from an available producer");
  const contract = control.evidence.find((e) => activeProducers.has(e.producer) && (e.sampling.minItems ?? 1) > 0);
  const now = Date.now();
  const { deployment } = read(fixture);
  const context = {
    subject: { tenantId: deployment.tenantId, workspaceId: deployment.workspaceId, deploymentId: deployment.deploymentId,
      agentId: deployment.agentIds[0], subjectId: null },
    window: { start: new Date(now - 60_000).toISOString(), end: new Date(now + 60_000).toISOString() },
    plan: { digest: plan.digest, policyDigest: plan.runtimePolicy.policyDigest, applicability: { state: "applicable" }, mode: "enforce" },
    invalidations: [], reviews: [], producers: catalog.producers
  };
  const unverified = {
    ref: { kind: "external", id: "g14-unverified-fixture", sha256: digest("unverified fixture") },
    producerId: contract.producer, provenance: { verified: false, detail: "G14 fixture has no producer proof" },
    recordedAt: new Date(now).toISOString(), claimedAt: null, binding: {}, verdict: "conforms", attributes: {}
  };
  const results = [[], [unverified]].map((items) => evaluateControl(control, items, context));
  assert(results.every((r) => r.dimensions.result === "not_evaluated" && r.admitted.length === 0));
  assert.equal(results[1].rejected[0].reason, "producer_unverified");
  const signed = writeSignedControlResults(workspace, "results.json", results);
  lockVault(workspace);

  function exportTo(dir, stdio) {
    execFileSync(process.execPath, [fileURLToPath(url("dist/cli.js")), "export", "oscal",
      "--out", dir, "--plan", "plan/plan.json", "--results", "results.json"], { cwd: workspace, stdio });
  }
  exportTo("export", "inherit");
  exportTo("repeat", "pipe");
  const dir = join(workspace, "export");
  const models = ["catalog", "profile", "assessment-results"];
  const files = [...models, "oscal-loss-report"].map((m) => `${m}.json`);
  for (const file of files) assert.deepEqual(readFileSync(join(dir, file)), readFileSync(join(workspace, "repeat", file)));
  const [cat, profile, assessment] = models.map((m) => read(join(dir, `${m}.json`))[m]);
  const [source] = profile.imports;
  assert.equal(source.href, "catalog.json");
  const selected = source["include-controls"].flatMap((row) => row["with-ids"]).sort();
  const controls = [...(cat.controls ?? []), ...(cat.groups ?? []).flatMap((group) => group.controls ?? [])];
  const catalogIds = new Set(controls.map((c) => c.id));
  assert.equal(catalogIds.size, controls.length);
  const resources = new Set(cat["back-matter"].resources.map((r) => `#${r.uuid}`));
  assert(controls.every((c) => (c.links ?? []).every((link) => resources.has(link.href))));
  assert.deepEqual(selected, [...applicable].sort());
  assert(selected.every((id) => catalogIds.has(id)));
  const excluded = plan.requirements.filter((r) => r.applicability !== "applicable");
  assert(excluded.length > 0);
  const decisions = props(profile.metadata, "requirement").map(JSON.parse);
  assert.deepEqual(decisions, plan.requirements);
  const reviewed = assessment.results.flatMap((r) => r["reviewed-controls"]["control-selections"]
    .flatMap((selection) => selection["include-controls"].map((c) => c["control-id"])));
  assert.deepEqual(sorted(reviewed), [control.id]);
  assert(reviewed.every((id) => selected.includes(id)));
  const resource = assessment["back-matter"].resources[0];
  assert.equal(assessment["import-ap"].href, `#${resource.uuid}`);
  assert.deepEqual(resource, profile["back-matter"].resources.find((r) => r.uuid === resource.uuid));
  assert(assessment.results.every((r) => !r.findings?.length));
  const observations = assessment.results.flatMap((r) => r.observations);
  assert.equal(observations.length, results.length);
  assert(observations.every((o) => props(o, "result")[0] === "not_evaluated"));
  assert.deepEqual(sorted(observations.flatMap((o) => props(o, "evidence"))), ["incomplete", "untrusted"]);
  assert.deepEqual(observations.flatMap((o) => (o["relevant-evidence"] ?? []).flatMap((e) => props(e, "rejection-reason"))), ["producer_unverified"]);
  assert.deepEqual(props(assessment.metadata, "results-sha256"), [signed.digestSha256]);
  const loss = read(join(dir, "oscal-loss-report.json"));
  assert.deepEqual(loss.inputs.map((r) => r.kind), ["catalog", "plan", "results"]);
  assert.equal(loss.inputs[2].digest, `sha256:${signed.digestSha256}`);
  assert.deepEqual(sorted(loss.losses.map((r) => r.model)), sorted(models));
  const lossCount = (model, field) => loss.losses.find((r) => r.model === model && r.amcField === field)?.count;
  assert(excluded.every((r) => lossCount("profile", `requirements[${r.controlId}]`) === 1));
  assert.equal(lossCount("assessment-results", "results[].dimensions.result=not_evaluated"), results.length);
  assert.equal(lossCount("assessment-results", "results[].rejected"), 1);

  mkdirSync(out);
  for (const file of files) {
    cpSync(join(dir, file), join(out, file));
    console.log(`${digest(readFileSync(join(out, file)))}  ${file}`);
  }
  console.log(`Byte-identical repeat: 4 files; ${catalogIds.size} catalog controls, ${selected.length} applicable, ${excluded.length} excluded/unresolved.`);
  console.log(`Assessment ${control.id}: missing and unverified evidence, ${observations.length} not-evaluated observations, 0 findings.`);
} finally {
  // Let the workspace's queued ledger checkpoint writes settle before deleting their directory.
  await Promise.resolve();
  rmSync(scratch, { recursive: true, force: true });
}
