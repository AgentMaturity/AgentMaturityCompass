import { chmodSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteExecutionRequest, RemoteExecutionResult } from "../src/sandbox/remoteExecution.js";
import { installFakeContainerCli, type FakeScript } from "./helpers/fakeContainerCli.js";

/**
 * HP-17 container backend against a fake docker/podman program (tests/helpers/fakeContainerCli.ts). No real container
 * program is ever run. The case-folding rule is fixed when the module loads, so each test loads it for a pinned platform.
 */
const IMAGE = `registry.example/tools/shell@sha256:${"a".repeat(64)}`;
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map(server => new Promise(done => server.close(done))));
  for (const root of roots.splice(0)) {
    try { chmodSync(join(root, "ws", "locked"), 0o755); } catch { /* only some tests lock it */ }
    rmSync(root, { recursive: true, force: true });
  }
});

async function load(os: "linux" | "darwin") {
  vi.resetModules();
  Object.defineProperty(process, "platform", { ...platform, value: os });
  try { return await import("../src/sandbox/containerBackend.js"); }
  finally { Object.defineProperty(process, "platform", platform); }
}

function fixture(name: "docker" | "podman" = "docker", script: FakeScript = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-ctr-")));
  roots.push(root);
  const ws = join(root, "ws");
  mkdirSync(join(ws, ".amc"), { recursive: true });
  mkdirSync(join(ws, "src"));
  mkdirSync(join(ws, "out"));
  writeFileSync(join(ws, "src", "a.txt"), "a");
  return { root, ws, fake: installFakeContainerCli(join(root, "bin"), name, script) };
}

const request = (over: Partial<RemoteExecutionRequest> = {}): RemoteExecutionRequest => ({
  script: "echo hi", workdir: "src", env: { PATH: "/usr/bin:/bin", HOME: "/home/someone", LANG: "C", USER: "someone" },
  writableDirectories: [], network: { kind: "deny" }, timeoutMs: 20_000, maxOutputBytes: 64_000,
  limits: { maxProcesses: 256, memoryMb: 1024, cpus: 1 }, fileTransfer: "none", ...over
});

async function run(os: "linux" | "darwin", f: ReturnType<typeof fixture>, over: Partial<RemoteExecutionRequest> = {},
  readDeny: readonly string[] = [], cli = f.fake.cli): Promise<RemoteExecutionResult> {
  const { containerBackend } = await load(os);
  return containerBackend({ cli, image: IMAGE }, { workspace: f.ws, readDeny }).run(request(over));
}

const refusal = (result: RemoteExecutionResult): string => {
  expect(result.kind).toBe("refused");
  if (result.kind !== "refused") return "";
  expect(result.receipt).toEqual({ backend: "container", provenByAmc: false, claimed: { isolation: "none", writes: "unknown", network: "unknown" }, detail: "no container was started" });
  return result.reason;
};
const ran = (result: RemoteExecutionResult) => {
  if (result.kind !== "ran") throw new Error(`expected a run, got: ${result.reason}`);
  return result;
};
const uidGid = `${process.getuid!()}:${process.getgid!()}`;

describe("container backend: the program", () => {
  it("runs the signed docker program and podman alike, with the exact fixed argv and the script passed by file", async () => {
    for (const name of ["docker", "podman"] as const) {
      const f = fixture(name, { run: { stdout: "out\n", stderr: "err\n", code: 3 } });
      const result = ran(await run("linux", f, { script: "echo hi" }));
      const runCall = f.fake.calls().find(call => call.argv[0] === "run")!;
      const launch = result.receipt.launch!;
      expect(launch.cli).toBe(f.fake.cli);
      expect(launch.cliVersion).toBe(`${name} version 0.0-fake`);
      expect(launch.argv).toEqual([f.fake.cli, ...runCall.argv]);
      const scriptMount = runCall.argv.find(arg => arg.endsWith("destination=/amc-run/script.sh,readonly"))!;
      const scratch = /^--mount=type=bind,source=(.*)\/script\.sh,destination/.exec(scriptMount)![1]!;
      expect(runCall.argv).toEqual(["run", `--name=${launch.containerName}`, "--rm", "--pull=never", "--network=none", "--read-only",
        "--cap-drop=ALL", "--security-opt=no-new-privileges", `--user=${uidGid}`, "--ipc=private", "--pids-limit=256", "--memory=1024m",
        "--memory-swap=1024m", "--cpus=1", "--tmpfs=/tmp:rw,nosuid,nodev,size=256m", "--workdir=/workspace/src", "--entrypoint=/bin/sh",
        `--mount=type=bind,source=${f.ws}/src,destination=/workspace/src,readonly`,
        `--mount=type=bind,source=${scratch}/script.sh,destination=/amc-run/script.sh,readonly`,
        "--env=LANG", "--env=USER", "--", IMAGE, "/amc-run/script.sh"]);
      expect(launch.containerName).toMatch(/^amc-[0-9a-f]{24}$/);
      expect(runCall.script).toBe("echo hi");
      expect(result).toMatchObject({ exitCode: 3, stdout: "out\n", stderr: "err\n", timedOut: false, cancelled: false, treeExitProven: true });
      expect(result.receipt).toMatchObject({ backend: "container", provenByAmc: false, claimed: { isolation: "container", writes: "declared-directories-only", network: "denied" } });
      expect(result.receipt.leftover).toBeUndefined();
      expect(f.fake.calls().map(call => call.argv.slice(0, 2))).toEqual([["--version"], ["image", "inspect"], runCall.argv.slice(0, 2), ["rm", "--force"], ["ps", "--all"]]);
      expect(f.fake.calls()[1]!.argv).toEqual(["image", "inspect", "--format", "{{.Id}}", "--", IMAGE]);
    }
  });

  it("gives the program exactly the allow-listed environment and forwards only names that mean something inside", async () => {
    const f = fixture();
    const env = { PATH: "/usr/bin", HOME: "/h", TMPDIR: "/t", SHELL: "/bin/zsh", LANG: "C", TERM: "xterm" };
    ran(await run("linux", f, { env }));
    for (const call of f.fake.calls()) expect(call.env).toEqual(env);
    const runCall = f.fake.calls().find(call => call.argv[0] === "run")!;
    expect(runCall.argv.filter(arg => arg.startsWith("--env="))).toEqual(["--env=LANG", "--env=TERM"]);
    expect(runCall.argv.join("\n")).not.toContain("xterm");
  });

  it("refuses a program not named docker or podman, one inside the workspace, and a link to a wrapper", async () => {
    const f = fixture();
    mkdirSync(join(f.root, "other"));
    const other = join(f.root, "other", "dockerd");
    writeFileSync(other, "#!/bin/sh\n"); chmodSync(other, 0o755);
    expect(refusal(await run("linux", f, {}, [], other))).toContain("which is not docker or podman");
    const inside = installFakeContainerCli(join(f.ws, "bin"), "docker").cli;
    expect(refusal(await run("linux", f, {}, [], inside))).toContain(`the container program ${inside} cannot be used`);
    const wrapper = join(f.root, "wrap", "docker");
    mkdirSync(join(f.root, "wrap"));
    symlinkSync("/usr/bin/env", wrapper);
    expect(refusal(await run("linux", f, {}, [], wrapper))).toContain("cannot be used: hook program resolves to a different command type, a wrapper");
    expect(f.fake.calls()).toEqual([]);
  });

  it("refuses an egress host list, AMC as root, bad limits and a bad variable name before calling the program", async () => {
    const f = fixture();
    expect(refusal(await run("linux", f, { network: { kind: "allow-hosts", hosts: ["example.com"] } }))).toContain("runs only with no network");
    expect(refusal(await run("linux", f, { limits: { maxProcesses: 0, memoryMb: 1024, cpus: 1 } }))).toBe("the container limits are not valid positive numbers");
    expect(refusal(await run("linux", f, { env: { "--privileged": "1" } }))).toBe("an environment variable name is not a plain name");
    vi.spyOn(process, "getuid").mockReturnValue(0);
    expect(refusal(await run("linux", f))).toBe("AMC is running as root, and the container backend refuses to run a container as root");
    expect(f.fake.calls()).toEqual([]);
  });

  it("refuses when --version fails, and a missing image with the pull command a person can run", async () => {
    const f = fixture("podman", { version: { code: 1, stderr: "cannot connect\n" } });
    expect(refusal(await run("linux", f))).toBe(`the container program ${f.fake.cli} did not answer --version: cannot connect`);
    f.fake.answer({ inspect: { code: 1, stderr: "Error: no such image\n" } });
    const reason = refusal(await run("linux", f));
    expect(reason).toContain(`the image ${IMAGE} is not on this machine`);
    expect(reason).toContain(`AMC never pulls images; a person can fetch it with: ${f.fake.cli} pull ${IMAGE}`);
    expect(f.fake.calls().some(call => call.argv[0] === "run" || call.argv[0] === "pull")).toBe(false);
  });
});

describe("container backend: mounts", () => {
  it("refuses a symbolic link on the mount path and a link inside a mount that points out of the workspace", async () => {
    const f = fixture();
    symlinkSync(join(f.ws, "src"), join(f.ws, "alias"));
    expect(refusal(await run("linux", f, { workdir: "alias" }))).toContain("the folder alias cannot be mounted: path traverses a symlink");
    expect(refusal(await run("linux", f, { workdir: "missing" }))).toContain("the folder missing cannot be mounted");
    writeFileSync(join(f.ws, "plain.txt"), "p");
    expect(refusal(await run("linux", f, { writableDirectories: ["plain.txt"] }))).toBe("the folder plain.txt cannot be mounted: it is not a directory");
    symlinkSync(join(f.ws, "src", "a.txt"), join(f.ws, "src", "inside-link"));
    ran(await run("linux", f));
    mkdirSync(join(f.root, "outside"));
    symlinkSync(join(f.root, "outside"), join(f.ws, "src", "escape"));
    expect(refusal(await run("linux", f))).toBe(`the symbolic link ${f.ws}/src/escape points out of the workspace, so the folder that holds it is not mounted`);
    rmSync(join(f.ws, "src", "escape"));
    symlinkSync(join(f.ws, "missing"), join(f.ws, "src", "dangling"));
    expect(refusal(await run("linux", f))).toContain("cannot be resolved");
  });

  it("refuses a hard link or a socket in a writable folder, and mounts a clean one read-write", async () => {
    const f = fixture();
    const clean = ran(await run("linux", f, { writableDirectories: ["out"] }));
    expect(clean.receipt.launch!.argv).toContain(`--mount=type=bind,source=${f.ws}/out,destination=/workspace/out`);
    linkSync(join(f.ws, "src", "a.txt"), join(f.ws, "out", "alias.txt"));
    expect(refusal(await run("linux", f, { writableDirectories: ["out"] }))).toContain("the writable folder /workspace/out cannot be mounted: Files here share their content with files outside this folder");
    rmSync(join(f.ws, "out", "alias.txt"));
    const server = createServer();
    servers.push(server);
    await new Promise<void>(done => server.listen(join(f.ws, "out", "s.sock"), done));
    expect(refusal(await run("linux", f, { writableDirectories: ["out"] }))).toContain("A program left a socket file or a pipe in this folder");
  });

  it("refuses a read-deny path under a writable mount whether it exists or not", async () => {
    const f = fixture();
    expect(refusal(await run("linux", f, { writableDirectories: ["out"] }, [join(f.ws, "out", "later.key")]))).toContain("lies inside a writable mounted folder");
    writeFileSync(join(f.ws, "out", "now.key"), "k");
    expect(refusal(await run("linux", f, { writableDirectories: ["out"] }, [join(f.ws, "out", "now.key")]))).toContain("lies inside a writable mounted folder");
    expect(refusal(await run("linux", f, { workdir: "out", writableDirectories: ["out"] }, [join(f.ws, "out")])))
      .toBe(`the folder /workspace/out would expose ${f.ws}/out, which the shell may not read`);
  });

  it("masks .amc at a writable workspace root and a read-deny file under a read-only mount (case-sensitive host)", async () => {
    const f = fixture();
    writeFileSync(join(f.ws, "src", "deny.txt"), "secret");
    const result = ran(await run("linux", f, { workdir: "", writableDirectories: [""] }));
    const argv = result.receipt.launch!.argv;
    expect(argv).toContain(`--mount=type=bind,source=${f.ws},destination=/workspace`);
    expect(argv.filter(arg => arg.includes("destination=/workspace/.amc,readonly"))).toHaveLength(1);
    expect(argv.find(arg => arg.includes("destination=/workspace/.amc,"))).toMatch(/source=.*\/mask-dir,destination=\/workspace\/\.amc,readonly$/);
    expect(refusal(await run("linux", f, { workdir: "", writableDirectories: [""] }, [join(f.ws, "src", "deny.txt")]))).toContain("deny.txt, which the shell may not read, lies inside a writable mounted folder");
    const readOnly = ran(await run("linux", f, { workdir: "src" }, [join(f.ws, "src", "deny.txt")]));
    expect(readOnly.receipt.launch!.argv.find(arg => arg.includes("destination=/workspace/src/deny.txt"))).toMatch(/source=.*\/mask-file,destination=\/workspace\/src\/deny\.txt,readonly$/);
  });

  it("closes Git's hooks and settings and the folders of an editor for changes, with the folder around them held in place", async () => {
    const f = fixture("docker", { run: { stderr: "sh: .git/config: Read-only file system\n", code: 1 } });
    mkdirSync(join(f.ws, ".git", "hooks"), { recursive: true }); mkdirSync(join(f.ws, ".vscode")); writeFileSync(join(f.ws, ".git", "config"), "");
    const result = ran(await run("linux", f, { workdir: "", writableDirectories: [""] })), argv = [...result.receipt.launch!.argv];
    const mount = (rel: string, end = ""): number => argv.indexOf(`--mount=type=bind,source=${f.ws}/${rel},destination=/workspace/${rel}${end}`);
    for (const rel of [".git/hooks", ".git/config", ".vscode"]) expect(mount(rel, ",readonly"), rel).toBeGreaterThan(-1);
    expect(mount(".git")).toBeGreaterThan(-1);
    expect(mount(".git")).toBeLessThan(mount(".git/config", ",readonly"));
    expect(result.stderr).toContain("amc: commands cannot change Git's hooks and settings here. Do it in your own terminal.");
  });

  it("on a case-insensitive host refuses any denied path inside any mount, .amc included", async () => {
    const f = fixture();
    writeFileSync(join(f.ws, "src", "deny.txt"), "secret");
    expect(refusal(await run("darwin", f, { workdir: "src" }, [join(f.ws, "src", "deny.txt")]))).toContain("on this case-insensitive file system a container cannot hide every spelling of it");
    expect(refusal(await run("darwin", f, { workdir: "" }))).toContain(`${f.ws}/.amc, which the shell may not read, lies inside a mounted folder`);
    ran(await run("darwin", f, { workdir: "src", writableDirectories: ["out"] }));
  });

  it("refuses a denied path it cannot check", async () => {
    const f = fixture();
    mkdirSync(join(f.ws, "locked"));
    writeFileSync(join(f.ws, "locked", "secret"), "s");
    chmodSync(join(f.ws, "locked"), 0o000);
    expect(refusal(await run("linux", f, { workdir: "src" }, [join(f.ws, "locked", "secret")]))).toBe(`${join(f.ws, "locked", "secret")}, which the shell may not read, cannot be checked (EACCES)`);
  });

  it("refuses a mount path holding a comma, colon, equals sign, quote or control character", async () => {
    const f = fixture();
    for (const name of ["a,b", "a:b", "a=b", "a\"b", "a'b", "a\nb", "a\tb"]) {
      mkdirSync(join(f.ws, name));
      expect(refusal(await run("linux", f, { workdir: name }))).toMatch(/holds a character \(comma, quote, colon, equals sign or control character\)|cannot be mounted/);
    }
    expect(f.fake.calls().filter(call => call.argv[0] === "run")).toEqual([]);
  });
});

describe("container backend: nothing from the request becomes a flag", () => {
  it("a crafted script, workdir, environment value or folder name cannot change the argv", async () => {
    const f = fixture();
    const baseline = ran(await run("linux", f)).receipt.launch!.argv;
    const shape = (argv: readonly string[]) => argv.map(arg => arg.replace(/^(--[a-z-]+)=.*$/, "$1"));
    const hostile = "--privileged\n-v /:/host --network=host\n$(touch /tmp/pwned) `id`";
    for (const name of ["--privileged", "-v", "$(id)", "--network=host"]) mkdirSync(join(f.ws, name));
    const cases: Partial<RemoteExecutionRequest>[] = [
      { script: hostile },
      { env: { ...request().env, LANG: hostile } },
      { workdir: "--privileged" }, { workdir: "-v" }, { workdir: "$(id)" },
      { writableDirectories: ["-v"] }
    ];
    for (const over of cases) {
      const result = await run("linux", f, over);
      const argv = ran(result).receipt.launch!.argv;
      expect(shape(argv)).toEqual(over.writableDirectories ? [...shape(baseline).slice(0, -6), "--mount", ...shape(baseline).slice(-6)] : shape(baseline));
      const separator = argv.indexOf("--");
      expect(argv.filter(arg => arg === "--")).toHaveLength(1);
      expect(argv.slice(2, separator).every(arg => arg.startsWith("--") && arg.length > 2)).toBe(true);
      expect(argv.slice(separator + 1)).toEqual([IMAGE, "/amc-run/script.sh"]);
      expect(argv.some(arg => arg === "--privileged" || arg.startsWith("--network=host") || arg === "-v")).toBe(false);
    }
    const scripts = f.fake.calls().filter(call => call.script !== undefined).map(call => call.script);
    expect(scripts).toContain(hostile);
    expect(f.fake.calls().filter(call => call.argv[0] === "run").every(call => !call.argv.join(" ").includes(hostile))).toBe(true);
    expect(refusal(await run("linux", f, { workdir: "--network=host" }))).toContain("holds a character");
  });
});

describe("container backend: timeout, cancel and removal", () => {
  const order = (f: ReturnType<typeof fixture>) => f.fake.calls().map(call => call.argv[0]);

  it("at the deadline kills the container by name, then terminates the program, then removes and lists it", async () => {
    const f = fixture("docker", { run: { hang: true } });
    const result = ran(await run("linux", f, { timeoutMs: 400 }));
    const name = result.receipt.launch!.containerName;
    expect(result).toMatchObject({ timedOut: true, cancelled: false });
    expect(order(f)).toEqual(["--version", "image", "run", "kill", "<terminated>", "rm", "ps"]);
    const calls = f.fake.calls();
    expect(calls[3]!.argv).toEqual(["kill", "--", name]);
    expect(calls[5]!.argv).toEqual(["rm", "--force", "--", name]);
    expect(calls[6]!.argv).toEqual(["ps", "--all", "--quiet", `--filter=name=${name}`]);
  }, 20_000);

  it("on cancel does the same, and reports cancelled", async () => {
    const f = fixture("podman", { run: { hang: true } });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 400);
    const result = ran(await run("linux", f, { signal: controller.signal }));
    expect(result).toMatchObject({ timedOut: false, cancelled: true });
    expect(order(f)).toEqual(["--version", "image", "run", "kill", "<terminated>", "rm", "ps"]);
    const aborted = new AbortController();
    aborted.abort();
    expect(refusal(await run("linux", f, { signal: aborted.signal }))).toBe("the call was cancelled before the container started");
  }, 20_000);

  it("reports a container it could not confirm removed as a leftover, and never as a proven exit", async () => {
    const f = fixture("docker", { ps: { stdout: "4f2a\n" } });
    const result = ran(await run("linux", f));
    const name = result.receipt.launch!.containerName;
    const leftover = `AMC could not confirm that container ${name} was removed; check with: ${f.fake.cli} ps --all --filter name=${name} and remove it with: ${f.fake.cli} rm --force ${name}`;
    expect(result.receipt.leftover).toBe(leftover);
    expect(result.stderr).toBe(`\n[amc: ${leftover}]`);
    expect(result.treeExitProven).toBe(false);
    f.fake.answer({ ps: { code: 1 } });
    expect(ran(await run("linux", f)).treeExitProven).toBe(false);
  });
});
