import { expect, test, vi } from "vitest";
import YAML from "yaml";
import { deploymentPlan } from "../../src/a4/a4Deploy.js";
import * as api from "../../src/console/assets/api.js";
import { register } from "../../src/console/assets/a4Activate.js";
import { stageAction, stageCards } from "../../src/console/assets/a4Cards.js";

const projectId = "a4p_clinic", releaseId = "rel_0123456789abcdef";
const plan = (target: "helm" | "compose") => {
  const { files } = deploymentPlan({ target, projectId, releaseId, agentId: "clinic", hostHint: "clinic-qa",
    destinationRef: "clinic.invalid:443", rollbackReleaseId: null });
  const data = JSON.parse(files.find(file => file.kind === "deploy-plan")!.bytes.toString()) as {
    target: string; image: { referenceScope?: string }; steps: Array<{ phase: string; command: string | null; note: string }>;
  };
  return { data, overlay: files.find(file => file.kind === "deploy-overlay")!.bytes.toString() };
};

test("an A4 Helm plan upgrades the existing release with its values and respects an explicit A4 opt-out", () => {
  const { data, overlay } = plan("helm");
  const commands = data.steps.filter(step => step.phase === "deploy").map(step => step.command);
  expect.soft(commands).toEqual([`helm -n clinic-qa upgrade amc deploy/helm/amc --reuse-values -f values.a4-${releaseId}.yaml --atomic --wait`]);
  expect.soft(JSON.stringify(data)).not.toContain("CHECKPOINT_DIR_NOT_SET");
  expect.soft(JSON.stringify(data)).toContain("digest takes precedence");
  expect.soft(overlay).toContain("amcHomeState");
  const saved = { repository: "registry.example.invalid/clinic/amc-studio", digest: "sha256:" + "b".repeat(64), requireDigest: true };
  const image = (YAML.parse(overlay) as { image: Record<string, unknown> }).image;
  expect.soft({ ...saved, ...image }).toEqual({ ...saved, tag: expect.any(String) });
  expect.soft(data.image.referenceScope).toBe("chart-default");
  expect.soft(JSON.stringify(data)).toContain("keeps the existing image repository");
  const advice = data.steps.filter(step => step.phase === "verify").map(step => step.note).join(" ");
  expect.soft(advice).toContain("new Studio pod");
  expect.soft(advice).toContain("approved restart");
  expect.soft(advice).toContain("restartedAt");
  expect.soft(overlay).not.toContain("mounts one volume");
  expect(plan("compose").data.steps.some(step => step.command?.startsWith("docker compose "))).toBe(true);
});

test("Activate shows an earlier signed Helm plan intact, without offering stale commands for copying", async () => {
  register();
  const load = stageAction("activate", "load-views");
  const deploy = stageCards("activate").find(card => card.id === "deploy")!;
  const current = plan("helm").data;
  const upgrade = "helm -n clinic-qa upgrade --install amc deploy/helm/amc -f earlier.yaml --atomic --wait";
  const force = "kubectl -n clinic-qa set env deploy/amc-amc -c amc-studio AMC_A4_PREVIEW=1";
  const verify = "helm -n clinic-qa history amc";
  const earlier = { target: "helm", steps: [upgrade, force, verify].map((command, i) => ({
    command, phase: i === 2 ? "verify" : "deploy", note: "Original <instruction>"
  })) };
  const original = JSON.stringify(earlier);
  const context = { project: { projectId }, allowed: {}, readiness: { items: [] } };
  let record: unknown;
  const request = vi.spyOn(api, "apiNativeRequest").mockImplementation(async path => path === "/releases"
    ? { releases: [{ releaseId }] } : path === "/releases/" + releaseId ? record : {});
  const render = async (value: unknown, reason: string | null = null) => {
    record = { releaseId, deploymentTarget: { kind: "helm" }, deployPlan: { plan: value, signatureValid: true, reason } };
    await load!({ button: { dataset: { project: projectId } }, projectPath: (path: string) => path }).pending;
    if (typeof deploy.render !== "function") throw new Error("Expected the release instructions renderer");
    return deploy.render(context);
  };
  try {
    const html = await render(earlier);
    expect(html).toContain(upgrade);
    expect(html).toContain(force);
    expect(html).toContain("Original &lt;instruction&gt;");
    expect.soft(html).toContain("Earlier Helm instructions");
    expect.soft(html).toContain("--reuse-values");
    expect.soft(html).toContain("replace the configured image repository");
    expect.soft(html).not.toContain(`data-copy="${upgrade}"`);
    expect.soft(html).not.toContain(`data-copy="${force}"`);
    expect(html).toContain(`data-copy="${verify}"`);
    expect(JSON.stringify(earlier)).toBe(original);
    const live = await render(current);
    expect(live).not.toContain("Earlier Helm instructions");
    const action = current.steps.find(step => step.phase === "deploy")!.command;
    expect(live).toContain(`data-copy="${action}"`);
    expect(await render(earlier, "PLAN_DIGEST_MISMATCH")).not.toContain(upgrade);
    expect(request.mock.calls.every(([, options]) => !options)).toBe(true);
  } finally { request.mockRestore(); }
});

test("Rollback offers typed IDs before a preview and a choice for each ID after it", async () => {
  register();
  const project = "clinic_rollback", context = { project: { projectId: project }, allowed: {}, readiness: { items: [] } };
  const request = vi.spyOn(api, "apiNativeRequest").mockImplementation(async path => path === "/releases"
    ? { releases: [{ releaseId }] } : path === "/releases/" + releaseId ? { releaseId } : {});
  const args = { button: { dataset: { project, release: releaseId } }, projectPath: (path: string) => path, value: () => "staging", headBinding: () => ({}) };
  try {
    await stageAction("activate", "load-views")!(args).pending;
    const card = stageCards("activate").find(item => item.id === "rollback")!;
    if (typeof card.render !== "function") throw new Error("Expected the rollback card");
    const html = card.render(context);
    for (const name of ["rollback-to", "rollback-manifest"]) expect(html).toContain(`<input name="${name}"`);
    stageAction("activate", "rollback-preview")!(args).got({ preview: { toReleaseId: "old-release", confirmManifestId: "old-rules" } });
    const choices = card.render(context);
    for (const [name, id] of [["rollback-to", "old-release"], ["rollback-manifest", "old-rules"]]) {
      expect(choices).toContain(`<select name="${name}"><option value="">None</option><option value="${id}">`);
    }
  } finally { request.mockRestore(); }
});
