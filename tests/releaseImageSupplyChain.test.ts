import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

const actionPath = ".github/actions/qualify-image-index/action.yml";
type Node = { uses?: string; name?: string; id?: string; run?: string; with?: Record<string, unknown> };
const read = (path: string) => readFileSync(path, "utf8");
const action = () => parse(read(actionPath)).runs.steps as Node[];

function unpinned(node: unknown): string[] {
  if (!node || typeof node !== "object") return [];
  const { uses } = node as Node;
  const errors = typeof uses === "string" && !uses.startsWith("./") && !/@[0-9a-f]{40}$/.test(uses) ? [uses] : [];
  return errors.concat(Object.values(node).flatMap(unpinned));
}

describe("release supply chain", () => {
  test("third-party actions in workflows and shipped composites use full commit SHAs", () => {
    const workflows = readdirSync(".github/workflows").filter(path => /\.ya?ml$/.test(path)).map(path => `.github/workflows/${path}`);
    const composites = existsSync(".github/actions")
      ? readdirSync(".github/actions", { recursive: true }).map(String).filter(path => /action\.ya?ml$/.test(path)).map(path => `.github/actions/${path}`)
      : [];
    expect([...workflows, ...composites, "action.yml", "amc-action/action.yml"]
      .flatMap(path => unpinned(parse(read(path))).map(use => `${path}: ${use}`))).toEqual([]);
    expect(unpinned({ steps: [{ uses: "actions/checkout@v6" }] })).toEqual(["actions/checkout@v6"]);
  });

  test.each([["release.yml", "image-tags", ["approve", "gate", "image"]], ["docker-runner.yml", "manifest", "build-and-push"]])(
    "%s publishes only from the qualified image index action", (workflow, job, needs) => {
      const publisher = parse(read(`.github/workflows/${workflow}`)).jobs[job];
      expect(publisher.needs).toEqual(needs);
      expect(publisher.permissions).toMatchObject({ packages: "write", "id-token": "write", attestations: "write" });
      expect(publisher.steps).toContainEqual(expect.objectContaining({ uses: "./.github/actions/qualify-image-index" }));
      expect(publisher.steps.some((step: Node) => step.run?.includes("imagetools create"))).toBe(false);
      if (workflow === "release.yml") expect(publisher.environment).toBe("release");
      else expect(publisher.if).toBe("github.event_name == 'push'");
    },
  );

  test("validates manifest members, signs and attests the exact index digest, then promotes", () => {
    const steps = action();
    const stage = steps.findIndex(step => step.id === "stage");
    const sign = steps.findIndex(step => step.run?.includes('cosign sign --yes "$IMAGE_REF"'));
    const attest = steps.findIndex(step => step.uses?.startsWith("actions/attest@"));
    const verify = steps.findIndex(step => step.run?.includes("gh attestation verify"));
    const promote = steps.findIndex(step => step.name === "Promote the verified index");
    expect(stage).toBeGreaterThanOrEqual(0);
    expect(sign).toBeGreaterThan(stage);
    expect(attest).toBeGreaterThan(sign);
    expect(verify).toBeGreaterThan(attest);
    expect(promote).toBeGreaterThan(verify);
    expect(steps[stage]?.run).toContain('"$REPOSITORY@$AMD64" "$REPOSITORY@$ARM64"');
    expect(steps[stage]?.run).toContain('[ "$LISTED" = "linux/amd64=$AMD64,linux/arm64=$ARM64" ]');
    expect(steps[attest]?.with).toMatchObject({
      "subject-digest": "${{ steps.stage.outputs.digest }}",
      "subject-name": "${{ inputs.repository }}",
      "push-to-registry": true,
    });
    expect(steps[sign]?.run).toContain('cosign verify --certificate-identity "$GITHUB_WORKFLOW_REF_URL"');
    expect(steps[verify]?.run).toContain('--source-digest "$SOURCE_COMMIT"');
    expect(steps[promote]?.run).toContain('imagetools create "${args[@]}" "$IMAGE_REF"');
  });
});
