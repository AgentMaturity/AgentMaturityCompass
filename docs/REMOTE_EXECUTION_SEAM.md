# Remote execution seam for the native shell

AMC's native shell normally runs commands on this machine, inside the operating system's sandbox (Seatbelt on macOS,
Bubblewrap on Linux). The remote execution seam is the place where a future backend could run the same command
somewhere else instead: in a container, on an SSH host, or in a small virtual machine.

**No remote backend ships.** This build has the seam, its written contract, and one reference backend called
`noop-refuse` that refuses every command with "remote execution is not configured". Nothing in it opens a network
connection or starts a container.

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

Then sign the file again (`amc tools sign`). Without the `remote` key nothing changes: the local sandbox runs exactly as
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
- **the limits**: a wall-clock deadline and a per-stream output cap;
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

## Known limits of the seam

- The local sandbox must still be available on the AMC machine for the shell to be offered at all; the remote backend
  replaces only where the admitted command runs.
- The shell's internal outcome has one "confined" flag, and a remote result sets it on the backend's claim, so the
  shell runs. The record keeps the claim apart: `enforcementLevel: "claimed-by-host"`, `treeExitProven: false`, and
  the receipt's `provenByAmc: false` and `outcome: "reported-by-host-not-proven"`.
- The Studio task API lists a tool's sandbox settings, but its schema does not yet describe the `remote` key.
