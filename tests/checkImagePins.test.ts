import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { checkImagePins } from "../scripts/check-image-pins.mjs";

const DIGEST = `sha256:${"a".repeat(64)}`;
const QUICKSTART_OK = `ARG NODE_IMAGE=node:22-bookworm-slim@${DIGEST}\nFROM \${NODE_IMAGE}\nRUN echo "\${AMC_TGZ_SHA256}  /tmp/amc.tgz" | sha256sum -c -\n`;
const trees: string[] = [];

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "amc-image-pins-"));
  trees.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

afterEach(() => {
  for (const root of trees.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("P0-35 check-image-pins", () => {
  test("a FROM on a floating tag fails", () => {
    const { errors } = checkImagePins(tree({ Dockerfile: "FROM node:22-bookworm-slim\n" }));
    expect(errors).toEqual(["Dockerfile:1 FROM node:22-bookworm-slim is not pinned by @sha256:<64 hex>"]);
  });

  test("FROM ${VAR} fails when the ARG default is a floating tag", () => {
    const { errors } = checkImagePins(tree({ Dockerfile: "ARG NODE_IMAGE=node:22-bookworm-slim\nFROM ${NODE_IMAGE} AS base\n" }));
    expect(errors).toEqual([
      "Dockerfile:1 ARG NODE_IMAGE default node:22-bookworm-slim is not pinned by @sha256:<64 hex>",
      "Dockerfile:2 FROM ${NODE_IMAGE} resolves to node:22-bookworm-slim, which is not pinned by @sha256:<64 hex>"
    ]);
  });

  test("FROM ${VAR} fails when the ARG has no default or is undeclared", () => {
    const { errors } = checkImagePins(tree({ Dockerfile: "ARG BASE\nFROM ${BASE}\nFROM $OTHER\n" }));
    expect(errors).toEqual([
      "Dockerfile:2 FROM ${BASE} has no pinned ARG default",
      "Dockerfile:3 FROM $OTHER has no pinned ARG default"
    ]);
  });

  test("a short or tag-only digest and an unpinned syntax frontend fail", () => {
    const { errors } = checkImagePins(tree({
      Dockerfile: "# syntax=docker/dockerfile:1\nFROM node@sha256:abc\nFROM node:22@sha256:" + "A".repeat(64) + "\n"
    }));
    expect(errors).toHaveLength(3);
    expect(errors[0]).toBe("Dockerfile:1 # syntax=docker/dockerfile:1 is not pinned by @sha256:<64 hex>");
  });

  test("pinned FROM, pinned ARG defaults, stage references, scratch and --platform pass", () => {
    const result = checkImagePins(tree({
      Dockerfile: [
        `# syntax=docker/dockerfile:1@${DIGEST}`,
        `ARG NODE_IMAGE="node:22-bookworm-slim@${DIGEST}"`,
        "FROM ${NODE_IMAGE} AS native-tools",
        "FROM native-tools AS build",
        `from --platform=$BUILDPLATFORM node@${DIGEST} as Tools`,
        "FROM tools",
        "FROM $NODE_IMAGE",
        "FROM scratch",
        ""
      ].join("\n"),
      "docker/Dockerfile.quickstart": QUICKSTART_OK
    }));
    expect(result).toEqual({ files: ["Dockerfile", "docker/Dockerfile.quickstart"], errors: [] });
  });

  test("scans docker/*Dockerfile* and deploy/**/Dockerfile*, joining continuation lines", () => {
    const { files, errors } = checkImagePins(tree({
      "docker/Dockerfile.quickstart": QUICKSTART_OK,
      "docker/README.md": "FROM node:22\n",
      "deploy/compose/nested/Dockerfile.api": "FROM \\\n  node:22-bookworm-slim\n"
    }));
    expect(files).toEqual(["deploy/compose/nested/Dockerfile.api", "docker/Dockerfile.quickstart"]);
    expect(errors).toEqual(["deploy/compose/nested/Dockerfile.api:1 FROM node:22-bookworm-slim is not pinned by @sha256:<64 hex>"]);
  });

  test("a quickstart without a sha256sum -c tarball check fails, also when it is only in a comment", () => {
    const pinned = `FROM node:22-bookworm-slim@${DIGEST}\nRUN npm i -g /tmp/amc.tgz\n`;
    for (const text of [pinned, `${pinned}# RUN sha256sum -c -\n`]) {
      const { errors } = checkImagePins(tree({ "docker/Dockerfile.quickstart": text }));
      expect(errors).toEqual(["docker/Dockerfile.quickstart does not verify its tarball with sha256sum -c"]);
    }
  });

  test("a tree with no Dockerfile fails closed", () => {
    expect(checkImagePins(tree({ "README.md": "none\n" })).errors).toEqual(["no Dockerfile found to check"]);
  });

  test("the repository's own Dockerfiles pass", () => {
    const result = checkImagePins(resolve(__dirname, ".."));
    expect(result.files).toEqual(["Dockerfile", "docker/Dockerfile.quickstart"]);
    expect(result.errors).toEqual([]);
  });
});

describe("HL-53 build-sea Node archive and injector pins", () => {
  const NAME = "node-v22.0.0-darwin-arm64.tar.gz";
  const HEX = "b".repeat(64);

  test("expectedSha256 reads the digest for the named file, also in the *name form", async () => {
    const { expectedSha256 } = await import("../scripts/build-sea.mjs");
    expect(expectedSha256(`${"c".repeat(64)}  node-v22.0.0-linux-x64.tar.gz\n${HEX}  ${NAME}\n`, NAME)).toBe(HEX);
    expect(expectedSha256(`${HEX} *${NAME}\n`, NAME)).toBe(HEX);
  });

  test("expectedSha256 refuses a missing name and a malformed digest", async () => {
    const { expectedSha256 } = await import("../scripts/build-sea.mjs");
    expect(() => expectedSha256(`${HEX}  node-v22.0.0-linux-x64.tar.gz\n`, NAME)).toThrow(/no SHASUMS256\.txt line/);
    expect(() => expectedSha256(`${"z".repeat(64)}  ${NAME}\n`, NAME)).toThrow(/malformed/);
  });

  test("verifyNodeArchive passes the archive whose bytes match and stops on any other", async () => {
    const { verifyNodeArchive } = await import("../scripts/build-sea.mjs");
    const dir = tree({ [NAME]: "archive bytes" });
    const archive = join(dir, NAME);
    const good = createHash("sha256").update("archive bytes").digest("hex");
    expect(verifyNodeArchive(archive, `${good}  ${NAME}\n`)).toBe(good);
    expect(() => verifyNodeArchive(archive, `${HEX}  ${NAME}\n`)).toThrow(`SEA build: ${NAME} does not match nodejs.org SHASUMS256.txt (want ${HEX}, got ${good})`);
  });

  test("postject is pinned to an exact version and importing the script builds nothing", async () => {
    const script = readFileSync(resolve(__dirname, "..", "scripts", "build-sea.mjs"), "utf8");
    expect(script).toMatch(/'postject@\d+\.\d+\.\d+[\w.-]*'/);
    expect(script).not.toContain("'postject',");
    const sea = resolve(__dirname, "..", "dist", "sea");
    const before = existsSync(sea);
    await import("../scripts/build-sea.mjs");
    expect(existsSync(sea)).toBe(before);
  });
});
