import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultToolsConfig, toolDefinitionSchema } from "../src/toolhub/toolsSchema.js";
import { runRemoteShell } from "../src/sandbox/remoteExecution.js";
import type { SandboxPolicy } from "../src/sandbox/sandboxTypes.js";
import { installFakeContainerCli } from "./helpers/fakeContainerCli.js";

/** HP-17: the signed `remote` block and the seam that records a backend's result as reported by the host. */
const IMAGE = `registry.example/tools/shell@sha256:${"b".repeat(64)}`;
const roots: string[] = [];
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const bash = (remote: unknown) => ({ ...defaultToolsConfig().tools.allowedTools.find(tool => tool.name === "bash")!,
  nativeSandbox: { kind: "os-native", writableDirectories: [], remote } });
const schemaError = (remote: unknown): string => {
  const parsed = toolDefinitionSchema.safeParse(bash(remote));
  return parsed.success ? "" : parsed.error.issues.map(issue => issue.message).join("; ");
};

describe("signed remote block", () => {
  it("accepts noop-refuse, an unknown name (refused when run) and a container pinned by digest", () => {
    expect(schemaError({ backend: "noop-refuse" })).toBe("");
    expect(schemaError({ backend: "ssh-host" })).toBe("");
    expect(schemaError({ backend: "container", container: { cli: "/usr/local/bin/docker", image: IMAGE }, memoryMb: 512, cpus: 0.5 })).toBe("");
  });

  it("refuses a tag-only image, a relative program, a container block with another backend, and container without one", () => {
    expect(schemaError({ backend: "container", container: { cli: "/usr/bin/docker", image: "ubuntu:24.04" } })).toBe("the image must be pinned by digest: name@sha256:<64 hex>");
    expect(schemaError({ backend: "container", container: { cli: "/usr/bin/docker", image: `ubuntu:24.04@sha256:${"b".repeat(63)}` } })).toBe("the image must be pinned by digest: name@sha256:<64 hex>");
    expect(schemaError({ backend: "container", container: { cli: "docker", image: IMAGE } })).toBe("the container program must be an absolute path");
    expect(schemaError({ backend: "container", container: { cli: "/usr/bin/doc\nker", image: IMAGE } })).toBe("the container program must be an absolute path");
    expect(schemaError({ backend: "noop-refuse", container: { cli: "/usr/bin/docker", image: IMAGE } })).toBe("remote.container is required with backend container and allowed only with it");
    expect(schemaError({ backend: "container" })).toBe("remote.container is required with backend container and allowed only with it");
    expect(schemaError({ backend: "Container" })).not.toBe("");
    expect(schemaError({ backend: "noop-refuse", extra: true })).not.toBe("");
    expect(schemaError({ backend: "container", container: { cli: "/usr/bin/docker", image: IMAGE, flags: ["--privileged"] } })).not.toBe("");
  });
});

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-remote-")));
  roots.push(root);
  const ws = join(root, "ws");
  mkdirSync(join(ws, "src"), { recursive: true });
  mkdirSync(join(ws, "out"));
  return { root, ws, fake: installFakeContainerCli(join(root, "bin"), "docker", { run: { stdout: "token=s3cr3t\n" } }) };
}
const policy = (ws: string, over: Partial<SandboxPolicy> = {}): SandboxPolicy => ({ writableRoots: [join(ws, "out")], timeoutMs: 20_000,
  network: "deny", scrubValues: ["s3cr3t"], readDeny: [], ...over });

describe("runRemoteShell", () => {
  it("refuses a backend this build does not have, with no host receipt", async () => {
    const { ws } = setup();
    const outcome = await runRemoteShell({ backend: "ssh-host" }, { script: "true", workspace: ws, cwd: ws, policy: policy(ws) });
    expect(outcome).toMatchObject({ confined: false, backend: "none", exitCode: null, treeExitProven: false, stdout: "" });
    expect(outcome.failure).toEqual({ kind: "unavailable", reason: expect.stringContaining(`names the remote execution backend "ssh-host", which this AMC build does not have`) });
    expect(outcome.remote).toBeUndefined();
    const containerWithout = await runRemoteShell({ backend: "container" }, { script: "true", workspace: ws, cwd: ws, policy: policy(ws) });
    expect(containerWithout.failure?.reason).toContain("which lacks its settings; the command was not run");
  });

  it("noop-refuse still refuses and its receipt is recorded as reported by the host", async () => {
    const { ws } = setup();
    const outcome = await runRemoteShell({ backend: "noop-refuse" }, { script: "true", workspace: ws, cwd: ws, policy: policy(ws) });
    expect(outcome.failure).toEqual({ kind: "unavailable", reason: "remote execution is not configured; the command was not run." });
    expect(outcome.remote).toEqual({ backend: "noop-refuse", claimed: { isolation: "none", writes: "unknown", network: "unknown" }, provenByAmc: false,
      detail: "reference backend; it runs nothing", outcome: "reported-by-host-not-proven" });
  });

  it("runs on the container backend: launch on the receipt, outcome reported by the host, secrets scrubbed, env allow-listed", async () => {
    const { ws, fake } = setup();
    vi.stubEnv("AMC_TEST_SECRET_TOKEN", "never-forwarded");
    vi.stubEnv("PATH", "/usr/bin:/bin");
    vi.stubEnv("TMPDIR", tmpdir());
    vi.stubEnv("LANG", "en_US.UTF-8");
    const outcome = await runRemoteShell({ backend: "container", container: { cli: fake.cli, image: IMAGE }, memoryMb: 256, cpus: 2 },
      { script: "cat token", workspace: ws, cwd: join(ws, "src"), policy: policy(ws) });
    expect(outcome).toMatchObject({ confined: true, backend: "none", failure: null, exitCode: 0, stdout: "token=[AMC_REDACTED]\n",
      writableRoots: [join(ws, "out")], timedOut: false, cancelled: false });
    expect(outcome.remote).toMatchObject({ backend: "container", provenByAmc: false, outcome: "reported-by-host-not-proven",
      claimed: { isolation: "container", writes: "declared-directories-only", network: "denied" } });
    const argv = outcome.remote!.launch!.argv;
    expect(argv).toEqual(expect.arrayContaining(["--memory=256m", "--memory-swap=256m", "--cpus=2", "--pids-limit=256", "--workdir=/workspace/src",
      `--mount=type=bind,source=${ws}/out,destination=/workspace/out`, `--mount=type=bind,source=${ws}/src,destination=/workspace/src,readonly`]));
    const allowed = new Set(["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "TMPDIR", "TMP", "TEMP", "TZ", "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE",
      "LC_MESSAGES", "LC_COLLATE", "LC_NUMERIC", "LC_TIME", "LC_MONETARY", "USERPROFILE", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT",
      "PAGER", "GIT_PAGER", "GIT_EDITOR", "GIT_TERMINAL_PROMPT", "AMC_STARTED_BY_AI"]);
    for (const call of fake.calls()) {
      expect(Object.keys(call.env).filter(name => !allowed.has(name))).toEqual([]);
      expect(call.env["LANG"]).toBe("en_US.UTF-8");
    }
    const forwarded = argv.filter(arg => arg.startsWith("--env=")).map(arg => arg.slice(6));
    expect(forwarded).toContain("LANG");
    expect(forwarded).toEqual(expect.arrayContaining(["PAGER", "GIT_PAGER", "GIT_EDITOR", "GIT_TERMINAL_PROMPT"]));
    expect(forwarded.filter(name => ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "SHELL"].includes(name))).toEqual([]);
    expect(argv.join(" ")).not.toContain("never-forwarded");
  });

  it("an egress host list is refused by the container backend with its receipt", async () => {
    const { ws, fake } = setup();
    const outcome = await runRemoteShell({ backend: "container", container: { cli: fake.cli, image: IMAGE } },
      { script: "true", workspace: ws, cwd: ws, policy: policy(ws, { allowHosts: ["example.com"] }) });
    expect(outcome.failure?.reason).toContain("runs only with no network");
    expect(outcome.remote).toMatchObject({ backend: "container", outcome: "reported-by-host-not-proven", detail: "no container was started" });
    expect(fake.calls()).toEqual([]);
  });

  it("a backend that fails outright is a runner failure: whether the command ran is unknown", async () => {
    const { ws, fake } = setup();
    fake.answer({ inspect: { stdout: "sha256:x\n", vanish: true } });
    const outcome = await runRemoteShell({ backend: "container", container: { cli: fake.cli, image: IMAGE } },
      { script: "true", workspace: ws, cwd: join(ws, "src"), policy: policy(ws) });
    expect(outcome.failure).toEqual({ kind: "runner-failure", reason: expect.stringMatching(/^the remote execution backend "container" failed: .*whether the command ran is unknown\.$/) });
    expect(outcome).toMatchObject({ confined: false, treeExitProven: false, exitCode: null });
  });
});
