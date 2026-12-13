import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { describe, expect, test } from "vitest";

const BUILDX_NODE24 = "docker/setup-buildx-action@f87e5991a6d7451dcb8d9637bfbc97413f497069";
const METADATA_NODE24 = "docker/metadata-action@dc802804100637a589fabce1cb79ff13a1411302";
const BUILD_PUSH_NODE24 = "docker/build-push-action@c3c9e263c25d99ce0380d002d59b67737d91b0dc";
const WORKFLOW_DIR = ".github/workflows";

function readWorkflow(name: string): any {
  return YAML.parse(readFileSync(join(WORKFLOW_DIR, name), "utf8"));
}

function actionReferences(): string[] {
  return readdirSync(WORKFLOW_DIR)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .flatMap((name) => {
      const workflow = readWorkflow(name);
      return Object.values(workflow.jobs ?? {}).flatMap((job: any) =>
        (job.steps ?? [])
          .map((step: any) => step.uses)
          .filter((uses: unknown): uses is string => typeof uses === "string"),
      );
    });
}

describe("AMC-1467 Docker action Node 24 migration", () => {
  test("uses only the reviewed native Node 24 Docker action pins", () => {
    const references = actionReferences();
    const buildx = references.filter((uses) => uses.startsWith("docker/setup-buildx-action@"));
    const metadata = references.filter((uses) => uses.startsWith("docker/metadata-action@"));

    // Each workflow sets up Buildx for both its native builds and index promotion.
    expect(buildx).toEqual(Array(4).fill(BUILDX_NODE24));
    expect(metadata).toEqual([METADATA_NODE24, METADATA_NODE24]);
  });

  test("preserves the Docker runner metadata and publication contract", () => {
    const workflow = readWorkflow("docker-runner.yml");
    const steps = workflow.jobs["build-and-push"].steps as any[];
    const buildx = steps.find((step) => step.name === "Set up Docker Buildx");
    const metadata = steps.find((step) => step.name === "Docker metadata");
    const publish = steps.find((step) => step.name === "Build runtime image");

    expect(buildx).toMatchObject({ uses: BUILDX_NODE24 });
    expect(buildx.with).toBeUndefined();
    expect(metadata).toMatchObject({
      id: "meta",
      uses: METADATA_NODE24,
      with: {
        images: "${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}",
      },
    });
    expect(metadata.with.tags).toContain("type=sha,prefix=");
    expect(metadata.with.tags).toContain("type=raw,value=latest,enable={{is_default_branch}}");
    expect(publish).toMatchObject({
      uses: BUILD_PUSH_NODE24,
      with: {
        context: ".",
        file: "Dockerfile",
        target: "runner",
        tags: "${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}:${{ github.sha }}-${{ matrix.arch }}",
        labels: "${{ steps.meta.outputs.labels }}",
      },
    });
    const manifest = (workflow.jobs.manifest.steps as any[]).find((step) => step.name === "Docker metadata");
    expect(manifest.with.tags).toContain("type=sha,prefix=");
    expect(manifest.with.tags).toContain("type=raw,value=latest,enable={{is_default_branch}}");
  });

  test("records the upstream runtime and no-product-change boundary", () => {
    const review = readFileSync(
      "docs/source-reviews/AMC-1467-docker-actions-node24.md",
      "utf8",
    );

    for (const required of [
      "docker/metadata-action@v6",
      "docker/setup-buildx-action@v4",
      "runs.using: node24",
      "v2.327.1",
      "No-bloat boundary",
      "No AMC runtime Node requirement changed",
    ]) {
      expect(review).toContain(required);
    }
  });
});
