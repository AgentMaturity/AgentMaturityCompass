# Remote execution seam for the native shell

AMC's native shell normally runs commands on this machine, inside the operating system's sandbox (Seatbelt on macOS,
Bubblewrap on Linux). The remote execution seam is the place where a future backend could run the same command
somewhere else instead: in a container, on an SSH host, or in a small virtual machine.

This build has the seam, its written contract, a reference backend called `noop-refuse` that refuses every command
with "remote execution is not configured", and one real backend, `container`, which runs the command in a local OCI
container through docker or podman on this machine (see "The container backend" below). There is no SSH or micro-VM
backend, and AMC itself opens no network connection for any backend.

**Status: implemented and tested with a stand-in program only. AMC's tests run the container backend against a fake
`docker` and `podman` that record what AMC asks for; it has never been run against a real container runtime.**

## Turning it on

Only the signed tools policy can choose a backend. In `.amc/tools.yaml`, under the `bash` tool's `nativeSandbox`
block:

```yaml
nativeSandbox:
  kind: os-native
  writableDirectories: ["."]
  remote:
    backend: noop-refuse
```

Then sign the file again (`amc tools sign`). The `container` backend needs its own block (see below); the policy is
refused if `remote.container` is missing with `backend: container`, or present with any other backend. Without the `remote` key nothing changes: the local sandbox runs exactly as
before. A backend name this build does not have refuses every shell command with a plain message; it never falls back
to running the command locally. An older AMC build that reads `nativeSandbox` but not `remote` refuses the whole tools
policy, because that block accepts no keys it does not know, so it cannot ignore the setting and run commands locally.

While a remote backend is selected, background jobs reach it through the same shell, and terminals
(`terminal_open`) are refused, because a terminal would still run on this machine.

## What AMC still does on this machine, for every backend

The backend is reached from inside the shell tool, after AMC has done everything it does today:

- checked the call against the signed tools policy, its command rules, the firewall, budgets and the organisation floor;
- asked for and recorded any approval a person had to give;
- opened the action's journal entry.

After the backend answers, AMC still removes secrets from the output, limits its size, writes the
`NATIVE_SHELL_CONFINEMENT` record (with the backend's receipt under `remote`), and hands the output to the model the
usual way. A backend cannot skip any of this, and it is never asked to decide whether a command is allowed.

## The contract a backend author must meet

The types are in `src/sandbox/remoteExecution.ts`. A backend receives:

- **the command**: a shell script that every rule and approval has already admitted, to run with `/bin/sh -c`;
- **the working folder**, as a path relative to the workspace, which the backend maps to its own copy;
- **the environment**: the same short allow-list the local shell gets. The backend must not add to it;
- **the writable folders** the signed policy grants, relative to the workspace. Everything else must be read-only;
- **the network rule**: no network, or only the hosts the signed policy lists;
- **the limits**: a wall-clock deadline, a per-stream output cap, and resource limits: processes (from
  `nativeSandbox.maxProcesses`, default 256), memory in MB and CPUs (from `remote.memoryMb` and `remote.cpus`, defaults
  1024 and 1). A backend that cannot apply a limit must refuse;
- **a cancellation signal**;
- **file transfer: none**. Files are not copied in either direction. A backend that needs to move files must change the
  contract first.

A backend returns either a refusal (nothing ran, with a reason) or a result: the exit status, whether it timed out or
was cancelled, the output (cut to the cap, with the number of bytes it dropped), whether it saw every process of the
command end, and a **containment receipt**.

The receipt states what isolation the backend *claims*: the kind (container, micro-VM, SSH host, or none), what it did
about writes, and what it did about the network. AMC cannot check a boundary on another machine, so the receipt always
says `provenByAmc: false`. This follows the same honesty rule as the local sandbox records: AMC reports what it
established, and a claim stays labelled as a claim.

The outcome is a claim too. AMC did not watch the command run, so the exit status, timeout, cancellation, output and
any refusal are what the host reported. AMC adds `outcome: "reported-by-host-not-proven"` to the recorded receipt for
every backend, whatever the backend returns, and the record type has no value that says proven.

On timeout and cancellation, the backend must stop the whole command, not just its first process, and say so in the
result. A backend that throws is recorded as a runner failure, and whether the command ran is reported as unknown.

## The container backend

```yaml
nativeSandbox:
  kind: os-native
  writableDirectories: ["."]
  remote:
    backend: container
    container:
      cli: /usr/local/bin/docker          # or the absolute path of podman
      image: docker.io/library/alpine@sha256:<64 hex digits>
    memoryMb: 1024                        # optional
    cpus: 1                               # optional
```

**What AMC checks before anything runs.**

- The program path is checked the way signed hook programs are (`resolveHookProgram` in
  `src/extensions/nativeCommandHookArgv.ts`): an absolute path outside the workspace, both as written and as resolved,
  a regular executable file, not a wrapper. AMC runs the resolved path, and its file name must be `docker` or `podman`.
- The image must be named by digest (`name@sha256:...`). A tag alone is refused when the policy is read. AMC never pulls
  an image: it asks the program whether the image is present (`image inspect`) and refuses with the `pull` command a
  person can run if it is not, and the run itself carries `--pull=never`.
- The network rule must be "no network". The signed `egress.allowHosts` list cannot be expressed exactly as a
  container setting, so with an egress list the backend refuses rather than allowing more or less than was signed.
- AMC must not be running as root. The container runs as AMC's own user and group id.

**The flags.** AMC builds the whole command line; none of it comes from the model or the workspace. Each value is one
`--flag=value` argument, and `--` comes before the image and its command, so no value can be read as another flag.
The container gets: its AMC-chosen `--name`, `--rm`, `--pull=never`, `--network=none`, `--read-only`, `--cap-drop=ALL`,
`--security-opt=no-new-privileges`, `--user=<uid>:<gid>`, `--ipc=private`, `--pids-limit`, `--memory` and
`--memory-swap` (equal, so no swap beyond the limit), `--cpus`, a private `/tmp` (tmpfs, 256 MB, nosuid, nodev),
`--workdir` and `--entrypoint=/bin/sh`. There is no `--privileged`, no host PID, IPC or network namespace, no device and
no container service socket.

**Mounts.** The workspace appears at `/workspace`. Only the working folder (read-only) and the signed writable folders
(read-write) are mounted, each resolved with the workspace path helper that refuses a path escaping the workspace or
passing through a symbolic link. A mounted folder that holds a symbolic link pointing out of the workspace, or one that
cannot be resolved, is refused; AMC walks each mounted folder for this on every call (up to 200,000 entries, then it
refuses), so a large working folder costs time, and a link created during a run is caught only on the next call. Each
writable folder also passes the same check the local sandboxes use: no file with a second hard link, no device, socket
or named pipe (up to 20,000 entries). A writable folder inside another writable folder is not mounted apart.

Paths the local shell may not read (AMC's `.amc` folder, the shell secret paths and the signed `readDeny`):

- a mount that is one of them, or lies inside one of them, is refused;
- inside a writable mount, any of them refuses the call, because a script could rename a parent folder or create the
  path later and so sidestep a mask by name. The one exception is `.amc` directly in the workspace root when the root
  is the writable mount: its parent is the mount point and it is itself a mount point, so neither can be renamed;
- on a case-insensitive file system (macOS and Windows hosts), any of them inside any mount refuses, because a mask by
  name cannot hide every spelling. In practice this means that on macOS the workspace root cannot be mounted: give the
  shell a `workdir` and writable folders that do not contain `.amc` or a denied path;
- otherwise (a read-only mount on a case-sensitive host) the path is covered with an empty read-only folder or file;
- a denied path that cannot be checked for a reason other than "does not exist" refuses.

A path with a comma, quote, colon, equals sign or control character is refused, because the container program's mount
syntax would read it. The script is written to a private temporary file and mounted read-only; it is never placed in a
shell string.

**Environment.** The container program is started with exactly the shell's allow-listed environment, and each variable
reaches the container by name (`--env=NAME`), so no value is ever on the command line. Variables that name host paths
or shells (`PATH`, `HOME`, `TMPDIR`, `TMP`, `TEMP`, `SHELL` and the Windows ones) are not forwarded; the image's own
`PATH` applies. The image must contain `/bin/sh`.

**Stopping.** At the deadline or on cancel, AMC kills the container by its name, then stops the container program
through the usual process supervision. After every run AMC removes the container (`rm --force`) and counts it as gone
only when a listing by its unique name comes back empty. If it cannot confirm that, the result and the
`NATIVE_SHELL_CONFINEMENT` record say which container may be left and how to remove it, and the call fails.

**The receipt** records the backend, the program's resolved path and its `--version` line, the image digest, the
container name and the exact argument list AMC built, with `provenByAmc: false` and
`outcome: "reported-by-host-not-proven"`.

**What this does not prove, and what to know before turning it on.**

- AMC does not prove that the container runtime enforced any of these flags. It records what it asked for.
- A user in the `docker` group can control the Docker daemon, which runs as root, so that user is root-equivalent on
  the host. Rootless podman is the safer choice. With rootless podman a mounted folder may not be writable by the
  container user without `--userns=keep-id`, which AMC does not pass; this has not been checked.
- On macOS, docker and podman run containers inside a Linux virtual machine. The mounts go through that machine's file
  sharing, and the isolation claims are about that machine's kernel.
- The program's own configuration still applies: a docker context or `DOCKER_HOST` set in its configuration can send
  the container to another machine. AMC passes no such variable, but it does not read the program's configuration.
- The folders are checked and then mounted by a separate program, the container service, which resolves the paths
  itself. A folder swapped for a link between AMC's check and the mount is not caught: passing an open folder handle
  does not work through a container service, and AMC does not re-inspect the container's mounts after it starts. The
  window is open only to a process that can write the parent folders of a mount source while the call starts. The
  container cannot use it, because no mount source lies inside another writable mount; a separate process on the host
  (another tool, a background job of the local shell, the user) can. Keep mount sources in folders such processes
  cannot write.
- A socket file inside a read-only mounted folder can be reached from the container (writable folders refuse sockets).
- Exit codes 125, 126 and 127 may come from the container program (it could not start the container) rather than from
  the script.
- The image must be present under its digest reference; an image built locally and never pushed has no digest and is
  refused.
- The script runs as a file (`/bin/sh /amc-run/script.sh`), not with `-c`.
- The `--version` and `image inspect` checks (up to 15 seconds each) and the final removal run outside the command's
  time limit.
- The flag spellings follow the docker and podman documentation and have never been run against either program. Not
  checked: whether podman accepts a bare `readonly` in `--mount`; whether `--user=<uid>:<gid>` works under rootless
  podman without `--userns=keep-id`; whether `--memory-swap`, `--cpus` and `--pids-limit` apply under rootless cgroups;
  whether older docker releases accept `--ipc=private` and `--pull=never`.

## Known limits of the seam

- The local sandbox must still be available on the AMC machine for the shell to be offered at all; the remote backend
  replaces only where the admitted command runs.
- The shell's internal outcome has one "confined" flag, and a remote result sets it on the backend's claim, so the
  shell runs. The record keeps the claim apart: `enforcementLevel: "claimed-by-host"`, `treeExitProven: false`, and
  the receipt's `provenByAmc: false` and `outcome: "reported-by-host-not-proven"`.
- The Studio task API lists a tool's sandbox settings, but its schema does not yet describe the `remote` key.
