import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * The sandbox passes its image value to `docker run` in the position where docker still reads its own options, so a
 * value that is not an image reference must be refused before any docker command runs. No test here may start docker:
 * every child-process entry point and the launcher are replaced with spies that throw if they are ever reached.
 */
const spies = vi.hoisted(() => {
  const refuse = (name: string) => () => {
    throw new Error(`${name} must not run in this test`);
  };
  return {
    spawnSync: vi.fn(refuse("spawnSync")),
    spawn: vi.fn(refuse("spawn")),
    execFile: vi.fn(refuse("execFile")),
    execFileSync: vi.fn(refuse("execFileSync")),
    exec: vi.fn(refuse("exec")),
    execSync: vi.fn(refuse("execSync")),
    wrapAnyOutcome: vi.fn(refuse("wrapAnyOutcome"))
  };
});

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawnSync: spies.spawnSync,
  spawn: spies.spawn,
  execFile: spies.execFile,
  execFileSync: spies.execFileSync,
  exec: spies.exec,
  execSync: spies.execSync
}));
vi.mock("../src/ledger/monitor.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/ledger/monitor.js")>()),
  wrapAnyOutcome: spies.wrapAnyOutcome
}));

import { handleSandboxRoute } from "../src/api/sandboxRouter.js";
import { buildSandboxDockerArgs, runSandboxCommand } from "../src/sandbox/sandbox.js";

const REFUSAL = "sandbox image must be a docker image reference";
const OPTION_LIKE = "--not-a-docker-option";
const workspace = mkdtempSync(join(tmpdir(), "amc-sandbox-image-"));

afterAll(() => rmSync(workspace, { recursive: true, force: true }));
beforeEach(() => {
  for (const spy of Object.values(spies)) spy.mockClear();
});

function childProcessCalls(): number {
  return Object.values(spies).reduce((sum, spy) => sum + spy.mock.calls.length, 0);
}

async function post(pathname: string, body: unknown): Promise<{ status: number; json: any }> {
  const req = Readable.from([Buffer.from(JSON.stringify(body), "utf8")]) as unknown as IncomingMessage;
  (req as any).method = "POST";
  (req as any).url = pathname;
  const state = { status: 0, body: "" };
  const res = {
    writeHead: (status: number) => {
      state.status = status;
      return res;
    },
    setHeader: () => res,
    end: (chunk?: string | Buffer) => {
      if (chunk !== undefined) state.body += chunk.toString();
    }
  } as unknown as ServerResponse;
  expect(await handleSandboxRoute(pathname, "POST", req, res, workspace)).toBe(true);
  return { status: state.status, json: state.body ? JSON.parse(state.body) : null };
}

const base = { agentId: "salesbot", command: "node", args: ["-v"] };
const expectedArgs = (image: string) => ["run", "--rm", "--network", "none", "-e", "AMC_AGENT_ID=salesbot", image, "node", "-v"];

const refusedValues: Array<[string, unknown]> = [
  ["a value that starts with a dash", OPTION_LIKE],
  ["a single dash", "-"],
  ["a single bracket", "["],
  ["a stray bracket after the tag", "node:20]"],
  ["a bracketed name outside the registry", "example.org/[::1]/agent"],
  ["a bracketed non-address", "[local]:5000/image"],
  ["a malformed IPv6 address", "[1:2:3]:5000/team/agent"],
  ["a bracketed registry with no image", "[::1]:5000/"],
  ["a space", "node 20"],
  ["a tab", "node\t20"],
  ["a newline", "node:20\n"],
  ["an empty string", ""],
  ["a leading dot", ".node"],
  ["a leading slash", "/node"],
  ["a number", 20],
  ["an array", ["node:20"]],
  ["an object", { name: "node:20" }]
];

describe("the sandbox refuses an image value that is not a docker image reference", () => {
  test("the docker-args preview accepts a valid image in this workspace", async () => {
    const reply = await post("/api/v1/sandbox/docker-args", { ...base, image: "node:20-alpine" });
    expect(reply.status).toBe(200);
    expect(reply.json.data.dockerArgs).toEqual(expectedArgs("node:20-alpine"));
  });

  test("the docker-args preview answers 400 for an option-like image instead of placing it in the image position", async () => {
    const reply = await post("/api/v1/sandbox/docker-args", { ...base, image: OPTION_LIKE });
    expect(reply.json?.data?.dockerArgs ?? []).not.toContain(OPTION_LIKE);
    expect(reply.status).toBe(400);
    expect(JSON.stringify(reply.json)).toContain(REFUSAL);
  });

  test("the run route answers 400 for an option-like image and runs no docker command", async () => {
    const reply = await post("/api/v1/sandbox/run", { ...base, image: OPTION_LIKE });
    expect(childProcessCalls()).toBe(0);
    expect(reply.status).toBe(400);
    expect(JSON.stringify(reply.json)).toContain(REFUSAL);
  });

  test("a missing command is still a 400 of its own on both routes", async () => {
    expect((await post("/api/v1/sandbox/run", { image: OPTION_LIKE })).status).toBe(400);
    expect((await post("/api/v1/sandbox/docker-args", { image: OPTION_LIKE })).status).toBe(400);
    expect(childProcessCalls()).toBe(0);
  });

  test.each(refusedValues)("both routes answer 400 for %s", async (_label, image) => {
    for (const pathname of ["/api/v1/sandbox/docker-args", "/api/v1/sandbox/run"]) {
      const reply = await post(pathname, { ...base, image });
      expect(reply.status, pathname).toBe(400);
      expect(JSON.stringify(reply.json), pathname).toContain(REFUSAL);
    }
    expect(childProcessCalls()).toBe(0);
  });

  test.each(refusedValues)("buildSandboxDockerArgs throws for %s", (_label, image) => {
    expect(() => buildSandboxDockerArgs({ workspace, ...base, image: image as string })).toThrow(REFUSAL);
  });

  test.each(refusedValues)("runSandboxCommand throws for %s before any docker command", async (_label, image) => {
    await expect(runSandboxCommand({ workspace, ...base, image: image as string })).rejects.toThrow(REFUSAL);
    expect(childProcessCalls()).toBe(0);
  });

  test("the run route still answers 500 when docker cannot be started", async () => {
    const reply = await post("/api/v1/sandbox/run", { ...base, image: "node:20-alpine" });
    expect(reply.status).toBe(500);
    expect(JSON.stringify(reply.json)).not.toContain(REFUSAL);
  });
});

describe("image references the repository uses are accepted unchanged", () => {
  test("no image uses the default", () => {
    expect(buildSandboxDockerArgs({ workspace, ...base })).toEqual(expectedArgs("node:20-alpine"));
  });

  test("a null image means no image: the preview and the builder use the default, and the run route gets as far as docker", async () => {
    const none: unknown = null;
    const preview = await post("/api/v1/sandbox/docker-args", { ...base, image: none });
    expect(preview.status).toBe(200);
    expect(preview.json.data.dockerArgs).toEqual(expectedArgs("node:20-alpine"));
    expect(buildSandboxDockerArgs({ workspace, ...base, image: none as string })).toEqual(expectedArgs("node:20-alpine"));
    const run = await post("/api/v1/sandbox/run", { ...base, image: none });
    expect(run.status).toBe(500);
    expect(JSON.stringify(run.json)).not.toContain(REFUSAL);
    expect(childProcessCalls()).toBeGreaterThan(0);
  });

  test.each(["[::1]:5000/team/agent:1.2", "[2001:db8::1]/team/agent"])("an IPv6 registry %s passes the preview and builder unchanged", async image => {
    const reply = await post("/api/v1/sandbox/docker-args", { ...base, image });
    expect(reply.status).toBe(200);
    expect(reply.json.data.dockerArgs).toEqual(expectedArgs(image));
    expect(buildSandboxDockerArgs({ workspace, ...base, image })).toEqual(expectedArgs(image));
  });

  test.each([
    "node:20-alpine",
    "node:20",
    "node:22-bookworm-slim",
    "node:22-bookworm-slim@sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392",
    "ubuntu:24.04",
    "terminalworld-sandbox",
    "sha256:REPLACE_WITH_THE_LOCAL_node:22-bookworm-slim_IMAGE_ID",
    "localhost:5000/team/agent:1.2",
    "registry.example.com:443/org/team/agent:v1.2.3",
    "ghcr.io/org/agent@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "7f/agent"
  ])("%s", (image) => {
    expect(buildSandboxDockerArgs({ workspace, ...base, image })).toEqual(expectedArgs(image));
  });
});

describe("the sandbox joins a network of its own", () => {
  const NETWORK_REFUSAL = "sandbox network must be a docker network name";

  test("a docker network name is accepted by the preview", async () => {
    const reply = await post("/api/v1/sandbox/docker-args", { ...base, networkName: "team_net-1.a" });
    expect(reply.status).toBe(200);
    expect(reply.json.data.dockerArgs.slice(0, 4)).toEqual(["run", "--rm", "--network", "team_net-1.a"]);
  });

  test.each([OPTION_LIKE, "host", "container:web", "name=web", "two words", ".net", 7])("%s is refused before any docker command", async (networkName) => {
    const reply = await post("/api/v1/sandbox/docker-args", { ...base, networkName });
    expect([reply.status, JSON.stringify(reply.json).includes(NETWORK_REFUSAL)]).toEqual([400, true]);
    await expect(runSandboxCommand({ workspace, ...base, networkName: networkName as string })).rejects.toThrow(NETWORK_REFUSAL);
    expect(childProcessCalls()).toBe(0);
  });
});
