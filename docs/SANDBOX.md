# Sandbox Mode

Sandbox mode executes agent commands in Docker and records sandbox execution evidence (`SANDBOX_EXECUTION_ENABLED` audit events).

## Native shell by platform

The native `bash` tool is offered to an agent only when AMC can confine it, or
when an operator explicitly accepts an unconfined shell on macOS. AMC decides
this once when it composes the agent's tools, on every surface: `amc agent-loop
run` and `chat`, `amc acp`, the TypeScript SDK, Studio native tasks and
delegated children.

| Platform | Default | With an explicit opt-in |
|---|---|---|
| Linux with a usable `/usr/bin/bwrap` | Offered, enforced at `linux-bwrap` | Same; the opt-in is ignored |
| Linux without Bubblewrap | Refused; the message names `/usr/bin/bwrap` | Still refused; AMC never falls back to an unconfined Linux shell |
| macOS with a root-owned `/usr/bin/sandbox-exec` | Offered, enforced at `macos-seatbelt` | Same; the opt-in is ignored |
| macOS without a usable `sandbox-exec` | Refused | Offered **unconfined**, with your full user rights |
| Windows and other platforms | Refused | Still refused |

A refused shell is not registered at all, so a guessed `bash` call is denied as
an unknown tool. The other workspace tools are unaffected.

On macOS, AMC confines the shell with Seatbelt (see
[Native macOS shell](#native-macos-shell-seatbelt)). Only when
`/usr/bin/sandbox-exec` is missing, or is not a root-owned system binary, is
the shell refused, and only then does an opt-in apply. An unconfined shell runs
`/bin/sh` as you: it can read files outside the workspace, including `~/.ssh`,
and it can reach the network. AMC's policy guards still evaluate each call and
the command gets an allow-listed environment (`PATH`, `HOME`, user, shell,
terminal, temp, locale and timezone variables; no provider keys, `AMC_*`
secrets or other tokens), but nothing confines the process. To accept that risk, use one of these opt-ins:

- `--unsafe-unconfined-shell` on `amc agent-loop run`, `amc agent-loop chat` or
  `amc acp`.
- `allowUnconfinedShell: true` in `AMCNativeClient.start()` options, which passes
  that flag to the spawned `amc acp`, or `unconfinedShell: "sdk-option"` for
  `openAgentSession()`.
- `AMC_UNSAFE_UNCONFINED_SHELL=1` in the environment of `amc studio start` or
  `amc up`. Studio reads it once, from its own process environment, when it
  starts, and starts each native task's `amc acp` with
  `--unsafe-unconfined-shell`, so the task's warning and receipts record
  `cli-flag`; only the exact value `1` counts. This is the only opt-in Studio's
  native tasks accept. The browser and the HTTP API cannot enable the shell:
  Studio's CLI bridge (`POST /cli/exec` and `/cli/batch`) refuses any request
  that carries `--unsafe-unconfined-shell`. The CLI, ACP and SDK never read this
  variable, because they can load project dotenv files and configured
  environment.

Studio's CLI bridge is also least privilege. Only the admin token and an OWNER
may run any command through it; an OPERATOR may run only `amc help` and
`amc commands` (without `--out`), and every other request from an OPERATOR is
refused with HTTP 403. A bridged command runs without Studio's vault passphrase,
credential store, PKCS#11 PIN, provider keys or other secrets in its environment.
It also has no terminal, so it cannot unlock the vault, even with a remembered
passphrase: a command that signs is refused with the CLI's own message and must
be run in a terminal. In host mode (Studio started with `AMC_HOST_DIR` set, or `amc up --demo`) the bridge does not exist: every
`/cli` path answers 404 to every caller the host router lets through (see "Host Mode (Multi-Workspace)
Limits" in SECURITY.md).

No workspace file can opt in. A `runtime.shell.allowUnconfined` key in
`.amc/amc.config.yaml` is not honoured, even when the file is signed, because a
workspace can sign its own config with keys a repository ships; a macOS refusal
then says so. Delegated children inherit the parent's decision and can never widen
it: a child of a refused parent is refused.

Every opted-in session prints this warning on stderr (never on the ACP protocol
stream). Studio returns the same text as `shell.reason` in the native-task
options and shows it as a banner in task setup. `AMCNativeClient` forwards only this exact native-shell warning from
the spawned `amc acp` process to the operator's stderr. Other child diagnostics
remain private. An unsafe option alone does not print a warning when Seatbelt
confines the shell; the warning must actually come from the child.

```text
WARNING: the native shell is UNCONFINED on darwin (opt-in: cli-flag). Commands run with your full user rights: files outside the workspace, ~/.ssh and the network are reachable. Receipts record enforcement: none.
```

The session also records one `NATIVE_SHELL_UNCONFINED_ENABLED` audit row
(`platform`, `optInSource`, `sessionId`). Each unconfined shell call records a
`NATIVE_SHELL_CONFINEMENT` row with `backend: "none"`, `confined: false`,
`enforcementLevel: "none"` and `optInSource` before the command runs. Confined
receipts carry `enforcementLevel: "enforced"` and `boundary: "linux-bwrap"` or
`"macos-seatbelt"`. When the backend confirmed the confinement, `enforcement`
records `boundary`, `hostWrites`, `reads`, `network` (`denied` or
`proxy-allowlist`), `allowHosts`, `processLimit` and `limitations`.

| | Linux (`linux-bwrap`) | macOS (`macos-seatbelt`) |
|---|---|---|
| Writes | Signed `writableDirectories`; private `/tmp` and `/dev`; the home folder of commands | Signed `writableDirectories`, a private per-call `TMPDIR`, the home folder of commands, `/dev/null` |
| Reads (`reads`) | Runtime roots and the workspace, read-only; `.amc`, workspace `readDeny` paths and the deny-list's paths inside the workspace masked (`workspace-ro-and-runtime`) | Everything your user can read, except the deny-list below (`open-except-denylist`). With `homeReading: closed`, nothing in the home folders except this folder, the home of commands and your tools (`home-closed`) |
| Network | Denied: separate network namespace and a seccomp socket filter; with a signed egress allowlist, only AMC's per-call proxy, through a relay inside the namespace (not yet run on Linux) | Denied, Unix sockets included, except socket files in the command's own `TMPDIR` and AMC's per-call proxy, which lets through only what the signed egress allowlist names |
| Processes | RLIMIT_NPROC of your process count at launch (from `/proc`) plus `maxProcesses` (default 256) | RLIMIT_NPROC of the count the kernel charges to your user at launch (measured from the kernel, not `ps`) plus `maxProcesses`; the shell refuses to run if the kernel does not enforce it |
| Process cleanup | Process-group kill at the deadline or on cancel. AMC also stops survivors in the launch group when the command exits. Bubblewrap uses a private PID namespace. | Process-group kill at the deadline or on cancel. AMC also stops survivors in the launch group when the command exits, and looks for programs that left the group (below). |

### Processes left running after a shell call

A native `bash` call runs in its own process group, with the launcher as the
group leader. AMC handles cleanup directly from outside that group. At the
deadline, on cancellation, or when processes remain after command exit, AMC
sends `SIGTERM` to the group. It sends `SIGKILL` if the group remains after the
grace period. The tool result reports when AMC stopped background processes.
Use a governed terminal session for long-running work. Those terminals have
their own lifecycle and stop when the owning session closes.

`amc session show` displays signed `NATIVE_SHELL_PROCESS_CLEANUP` records when
AMC finds remaining processes or cannot determine cleanup. Each record identifies
the call and phase, gives the observed count when available, and states whether
AMC requested a stop and whether it observed the process group exit. AMC
confirms exit only when the operating system reports the group is absent.
An already empty group at command exit needs no cleanup record. Turn end and
orderly shutdown can recheck unresolved groups while AMC holds the call's
cleanup state. Those checks observe group presence only. Once AMC observes
a group is gone, it retires that group ID. The record contains no process IDs,
command names, arguments or environment values.

On macOS, Seatbelt confines the shell's access. Cleanup covers the original
process group for both confined and explicitly unconfined calls. Processes in
that group can ignore `SIGTERM`. They cannot ignore `SIGKILL`.

After a confined command on macOS, AMC also looks for programs that left the
group, for example with `setsid` or `detached: true` in Node. It ends a program
whose environment names the private temporary folder of this command, and
everything that such a program started. The output says which: "AMC ended a
program that this command had left running: node (number 4242)." A command
started with `job_start` has a folder of its own and runs on.

macOS hides the environment of its own programs, such as `/bin/sh` and
`/usr/bin/perl`. When one of those may come from the command, AMC leaves it
running, names it with its number, and records that it did not see everything
end. The same goes for a program that got another environment. The result
of the step is then unknown until a person settles it with `amc action resolve`.
AMC does not see a program that got another environment, works outside the
folders of the command and is not from `/bin` or `/usr/bin`.
When the list of processes cannot be read in time, the record says so. An
explicitly unconfined call has only the check of the group.

On Linux, Bubblewrap uses a private PID namespace. The kernel ends the
processes inside it when the namespace's initial process exits, including
processes in different groups within the namespace. AMC's cleanup record
describes the launch process group visible from the host.

If AMC dies mid-call, AMC performs no further cleanup. On Linux, Bubblewrap's
`--die-with-parent` behavior still applies. On macOS, processes may survive.
A later runner cannot reconstruct the survivor state. For an interrupted
session, `amc session verify` reports the shell process state as unknown.
It checks signed records and does not search the host for survivors.

## Native Linux shell tools

Native `agentToolset` shell calls on Linux use the Bubblewrap backend. This is
a separate path from the Docker command below. The constrained Ubuntu backend
and corrected signed native CLI path have separate dated acceptance receipts.
The installed CLI at `9d963469` passed on Ubuntu 24.04 ARM64. Binary discovery alone does
not qualify a machine or establish that a command was confined.

The backend requires a root-owned, non-setuid `/usr/bin/bwrap`, an x64 or arm64
Linux host, working unprivileged user namespaces, seccomp, and support for
`--disable-userns`, `--assert-userns-disabled`, and `--json-status-fd`. Missing or
unsupported prerequisites refuse the shell call. AMC does not install the
binary automatically and this native path never falls back to an unconfined
shell.

Write authority comes from the verified, signed `bash.nativeSandbox` definition
in the workspace tools configuration. Add this object to the existing reviewed
`bash` tool definition, then sign the policy with `amc tools sign`:

```yaml
nativeSandbox:
  kind: os-native        # Bubblewrap on Linux, Seatbelt on macOS; linux-bwrap is Linux-only
  writableDirectories:
    - workspace/output
  readDeny:              # optional: exact paths the shell may neither read nor write
    - ~/.config/my-tool
  homeReading: closed    # optional: on a Mac, close the rest of your home folder for reading
  environmentNames:      # optional, needs version 4: names of your environment that a command gets with their values
    - DATABASE_URL
  maxProcesses: 256      # optional: processes the shell may add to your charged count at launch
```

Each entry names an existing relative directory inside the selected workspace
that does not contain your home directory;
it is not a glob and has no `/**` suffix. An empty list permits no host writes.
The explicit requirement refuses use by legacy ToolHub, non-Linux composition
or a replacement tool body that cannot supply the bound native implementation.
Without the field, the native Linux shell remains confined with no writable
host directories; it does not impose that new requirement on other runtimes.

### Your home folder

On Linux a command sees nothing of your home folder but this workspace and your
tools. On a Mac, `homeReading: closed` does the same, and `amc init --coding` and
`amc init --regulated` put it into new folders. In an older folder an owner adds the
line under `nativeSandbox` and signs the file with `amc tools sign`.

What a command can still read in your home folder:

- this workspace, and its Git folder when the workspace is a linked copy or a module of Git
- the home folder that commands have for themselves
- each folder in your `PATH`, but never the folder above it
- the folders of nvm, Volta, pyenv, rbenv, Rust, asdf, mise, uv, pipx and Poetry, and the one that `JAVA_HOME` names

A program that lies somewhere else in your home folder stops with "Operation not
permitted", and AMC says under the output what may be the reason. A folder in a larger project cannot read
the Git folder of that project, so work at its top. A command can still learn that a
file with an exact name exists. Other disks stay open for reading. A workspace that
is your home folder itself is refused.

The old `bash.allow.paths` mount recipe was incompatible with the command-only
shell interface. Those `allow.paths` and `deny.paths` fields remain ordinary
per-call argument checks; they are never interpreted as shell mounts or
silently migrated. Review any old shell path rules when adopting the new
object. Permissions granted to `fs.write` or `fs.edit` do not also grant shell
writes. Wildcards, symlink directory grants, paths outside the selected
workspace, and `.amc` grants are refused. A policy change between admission and
execution refuses the call rather than changing its authorized write scope.
[What AMC looks for in a folder before a command](#what-amc-looks-for-in-a-folder-before-a-command)
says how large a folder may be and which files stay closed.

The shell sees read-only system runtime files and the selected workspace, with
`.amc` masked. Explicit host write grants are mounted separately. Scratch space
at `/tmp` and the private `/dev` is not a host write grant. The process receives
a minimal environment without AMC credentials or the host home directory.
Network and IPC namespaces are separate, capabilities are dropped, nested user
namespaces are disabled, and a seccomp filter denies socket creation/connection
and io_uring entry points, including alternate syscall ABIs. One call passes: a
connected pair (`socketpair`, family AF_UNIX, kind SOCK_STREAM), through which
Node reads from a program that it started. The pair reaches nothing outside the
command. This part has unit tests and a case in the escape suite that runs only
on Linux. Socket egress is
denied even if other network tools have a signed host allowlist; use the governed
network tools for those operations. With a signed `nativeSandbox.egress`, the
shell keeps its empty network namespace and runs under a small relay
([ADR-008](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/adr/008-native-shell-containment.md)): AMC's proxy listens on a Unix
socket in the launcher's private directory, bound read-only at `/amc-egress`
with AMC's own Node binary mounted read-only by descriptor (not copied); the relay listens on 127.0.0.1 inside the
namespace and forwards there. For that call the socket filter allows Unix, IPv4
and IPv6 sockets only (other families and io_uring stay denied), and AMC covers
every socket file that it finds in the workspace with `/dev/null`. This Linux path is unit-tested (its arguments, its socket filter
and the relay on macOS) but has not yet been run on Linux. `readDeny` paths inside the
workspace are masked; other host paths are not mounted at all, and a `readDeny`
path under the system runtime roots is refused. The paths the macOS profile
below denies (the home credential stores, AMC's own home and secret files) are
not mounted either, and any of them that lies inside the workspace (a workspace
in your home directory, an AMC home or a passphrase file kept in the project) is
masked the same way; one under the runtime roots refuses the launch.

Procfs is intentionally absent so the command cannot reopen launcher-owned
status descriptors. Programs that depend on process introspection, `/dev/fd`,
host user configuration, or an exposed network may fail. Host processes that
concurrently alter the workspace are outside this subprocess boundary. This
backend does not establish confidentiality between project files or count
attempted denied operations.

`NATIVE_SHELL_CONFINEMENT` audit evidence records the backend/platform, actual
write mounts, signed policy digest, enforcement scope, exit/cancellation/timeout,
output truncation, and whether process-group cleanup was confirmed. For native
sessions, that receipt uses the session's own signed, enveloped writer. Only a
complete Bubblewrap command-exit message on the private status descriptor can
set `confined: true`; stdout text or an exit status alone cannot. Interrupted or
incomplete status reporting remains unconfirmed. An absent receipt, failed
launcher, nonzero command, or unconfirmed cleanup cannot produce a successful
native shell tool outcome.

This confines the shell subprocess. AMC itself and worker-thread Code Mode are
not thereby confined; Code Mode continues to refuse execution until the whole
process has a real enforcement boundary. macOS Seatbelt and the Docker command
retain their separate scopes.

The final Linux qualification must exercise successful granted writes, outside
and symlink write denial, TCP and pathname Unix-socket denial, cancellation and
escaped-descendant cleanup, missing/broken launchers, and signed native receipts.
The earlier 36-case Ubuntu backend receipt covers that component boundary;
the installed corrected native CLI path passed 41 assertions covering six
actual shell calls, signed confinement outcomes and independent cold verification. See the
[Ubuntu setup guide](NATIVE_SANDBOX_UBUNTU.md) for the exact profile and scope.
Bubblewrap's official
[project](https://github.com/containers/bubblewrap) and
[option reference](https://github.com/containers/bubblewrap/blob/main/bwrap.xml)
describe the namespace, seccomp, and launcher-status interfaces used here.

## What AMC looks for in a folder before a command

Commands run in ordinary projects: with `node_modules`, in a copy made with
`git clone`, or beside a socket file of another program. Before a command starts,
AMC looks through the folders that it may change and closes what leads outside:

- **A file with a second name outside the folder** (a hard link). `git clone` of a
  local folder and package stores make such files. A command can read it and cannot
  change it. When it lies in `node_modules`, `.venv` or `venv`, that whole folder is
  closed for changes. For other files, except the ones in `.git/objects`, AMC looks
  for the second name in the places that commands may not read, such as `~/.ssh`.
  When it lies there, or when AMC cannot tell within one second, the command cannot
  read the file either.
- **Socket files and pipes of other programs.** A command cannot connect to them,
  write into them, read from them or move them.

A command that failed because of a closed file gets one line below its output that
names the reason. The signed row holds the number of closed files and the names of
closed folders, never the name of a file.

A command does not run, and AMC says why, when there are more than 500,000 files,
when the look takes more than 10 seconds, when more than 200 files share their
content with files outside (in a copy made with `git clone`, `git gc` in your own
terminal ends that), when more than 200 socket files and pipes lie there, when a
device file lies there, when AMC may not read one of the folders, or, on Linux, when a
file has a name that is not valid UTF-8. A command in a
container and a terminal that an agent opens do not close single files: they run only
where AMC finds none.

On a Mac AMC keeps the answer for one minute, for the same folders and the same signed
list. What a program outside the fence makes in that minute is not seen. After a command
that failed because of a closed file, and on Linux always, AMC looks again.

## What a command cannot change, because your programs start it

Git runs its hooks and what its settings name. An editor and other assistants run what
their own folder names. A command that writes there would run later with all your
rights. So these places are closed for changes, whatever the signed list says. There is
no switch for it:

- in `.git`: `hooks`, `config`, `config.worktree` and `commondir`, also in the Git
  folders of modules and linked copies; a `.git` that is a file;
- what three settings of Git in this folder name: the folder of `core.hooksPath`, each
  file of `include.path` and `includeIf`; and scripts that a hook links to;
- the same places in a Git folder that lies deeper inside, when Git's list of this folder
  names it, as it does for a submodule;
- `.vscode`, `.idea`, `.cursor`, `.claude`, `.codex`, `.gemini`, `.pi`, `.mcp.json` and
  `.husky` at the top of the folder.

When such a place is a link, the link and what it leads to are closed, also when nothing
is there yet. When a folder on the way is missing, a command cannot make that folder.

A command can still add, commit, branch, stash, merge, rebase and tag. The file tools of
an AI can still change the places in the last line, after your yes, where you see the
text. A command that failed for this reason gets one line below its output that says so.

Commands cannot open `.amc`, so Git leaves that folder out for them: `git add -A` takes
your files and not AMC's. When you committed `.amc` yourself, it stays as you committed
it, and Git lists its files as not permitted.

**Your name in a commit.** Git does not see your own settings inside the fence. When this
folder holds no name, a commit stops, and AMC says what to type in your own terminal:
`git config user.name "Your name"` and `git config user.email "you@example.org"`.
Or give the commands of all your chats your name: **Settings**, **Tools and connections**,
**Your name in commits of an AI**. The terminal and an account in the
browser each keep their own, so for chats in the terminal use
`amc settings set code.chat-name "Sam Fox <sam@example.org>"`.
**Use my name from Git** fills it in. It is your own setting, off at first. The commands get
it as `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL` and the two for the committer, so they can read
it. The signed row of a command says that these names were there and not what they hold. A
name in the settings of the folder wins, and a command in a container gets none.

**An unfinished rebase** can hold lines that start a program, and Git runs them when you
go on with it. AMC names a rebase that a command left behind or changed. Read it with
`git rebase --edit-todo`, or end it with `git rebase --abort`.

**On Linux** a place that does not exist yet cannot be closed. When a command makes one,
AMC gives it the ending `.stopped-by-amc` right after the command and says so. While the
command runs, it counts. This part has not run on a Linux computer yet.

**What stays open.** A command can change `package.json`, a `Makefile` and every other
file that you start yourself. Look at such a change before you run it. A script that
another setting of Git names, such as `core.fsmonitor`, a filter or `diff.external`, and a
script that a hook calls are open as well. So is a Git folder that a command makes itself.
Git reads the settings of such a folder also when you type `git status` further up, once
it stands in Git's list. AMC names a folder that a command added there: look at its
`.git/config` before you use Git here. Places that only your own Git settings outside this
folder name are not closed. A command in a container and a terminal
that an agent opens close the fixed places, and not what the settings of Git name.

A rule against `git push` also stops `git -C . push`, `git -c a=b push` and
`git --no-pager push`.

The signed row about a command says that Git's places were closed, how many places there
were, and how many got another name. It does not say which.

## The home folder of commands, and your own tools

Commands have a home folder of their own, one for each workspace. What a build downloads
or prepares stays there, so the next one is quick. It lies among your caches, open for
nobody else: `~/Library/Caches/amc/commands/…` on a Mac, `$XDG_CACHE_HOME/amc/commands/…`
or `~/.cache/amc/commands/…` on Linux. The folder for short-lived files is new for each
command. A command can leave something wrong in this home folder for the next one, as it
can in `node_modules`. This counts for the checks after a change too, because they use the
same folder: a line in its `.npmrc` can make a failing `npm test` pass. `amc sandbox
downloads empty` gives them a clean one. All of it stays inside the fence. No program of yours reads the folder,
and AMC's own Git calls and the try of the fence do not get it. When the folder is a link,
lies in the workspace or in a closed place, or cannot be made, a command gets a new, empty
home instead.

`amc sandbox downloads` shows how much it holds, and `amc sandbox downloads empty` empties
it. **Settings**, **What an AI may do** shows the same. AMC empties nothing while a command
runs, or while a legal hold covers caches. A signed row `COMMAND_DOWNLOADS_EMPTIED` holds
the person and the size.

Tools that you installed for yourself look for the rest of themselves in your home folder.
AMC tells a command where these places are, when they exist: `RUSTUP_HOME`, `PYENV_ROOT`,
`RBENV_ROOT`, `VOLTA_HOME`, `ASDF_DATA_DIR`, `MISE_DATA_DIR`, `NVM_DIR` and `JAVA_HOME`. It
takes each from the environment that AMC runs in, or uses the usual place. A command can
read them and not change them. A place in a closed folder is left out, and so is one that
holds your whole home folder or the workspace. On Linux AMC mounts these places and
`~/.cargo/bin`, and puts the entries of your `PATH` that lie in them before the system's.
The signed row holds the names, never where they lead.

No other name of your environment reaches a command unless an owner adds it.

### A value that your tests need

Many projects need a value such as `DATABASE_URL`, and the usual `.env` is closed for the commands of an AI. When a command fails and it or its output names a value that AMC has and commands do not get, the chat says so. An owner names it:

- on the page **What an AI may do**, with Pro on, in the row **Run commands** under **Values for commands** (the line in the chat leads there too), or
- in the terminal chat: `/rules value DATABASE_URL`. `/rules remove DATABASE_URL` takes it away again.

The signed list holds the name and never the value: `environmentNames: [DATABASE_URL]` in `nativeSandbox`. It needs `version: 4`.
A command gets the value that the name has where AMC runs. Set it there first, for example `DATABASE_URL=postgres://localhost/test amc`.
The page says for each name whether AMC has a value for it. An AMC that the Mac app started usually does not know the values of your shell.

- All commands in the fence get the value: those of the AI, the checks, and your own commands with `!`. A command on another machine does not.
- AMC takes a value of 8 letters or more out of what a command prints, so the AI and the record see `[amc:redacted]`. It takes out
  a shorter one too when the name sounds like a key or a password, such as `SHOP_TOKEN`. Every other short value stays readable.
- A command can still write the value into a file, change it, or send it to a site that is open. Use a value that is only for tests.
- AMC refuses names that open a password store or belong to an AI company, its own names (`AMC_…`), and names that change how each program
  starts, which settings it reads or where it connects: `PATH`, `HOME`, `NODE_OPTIONS`, `GIT_…`, `SSH_…`, `LD_…`, `DYLD_…`, `XDG_…`, the names of a proxy and those of certificates.

A chat that is open on the page stops at such a change. Press **Go on under the new rules** there. A chat in the terminal follows from your next question on.

## How long a command may run, and how much of its output the AI sees

An ordinary command ends after 2 minutes, or after up to 10 when the AI asks for more. A command in the background has [its own time](AGENT_LOOP_CONTINUITY.md#commands-that-run-on-in-the-background). The AI sees 64 KB of each of the two outputs of a command. AMC leaves out the middle of a longer one, and says so.

You can choose less for your own chats, in Settings under Chat with Pro on, or in a terminal:

```bash
amc settings set chat.command-time 5       # 1 to 10 minutes
amc settings set chat.command-output 16    # 16, 32 or 64 KB
```

Both count in new chats and in `amc ask`. For one chat, use the sliders in the message bar, or start `amc chat` or `amc agent-loop run` with `--command-minutes 5` and `--command-output-kb 16`. For `amc ask`, type `--set chat.command-time=5`. The numbers also count for the helpers of an AI. When a command reaches your time, the AI reads that this was the longest time in this chat. The checks of the workspace keep their own time.

## A command of your own, and a try of the fence

In the chat of the terminal, a line that begins with `!` is a command of your own:

```text
you> !npm test
you> Why does the second test fail?
```

AMC runs it inside the same fence as the commands of the AI, with the same folders,
sites and closed places. It asks no question, because you typed the command. A "never" of
the signed list counts for you too. Its limits on folders or sites in the words of a
command count for an AI only. Its
output goes along with your next ordinary message, as text from outside: at most
32,768 bytes, the middle left out, and keys replaced. A message that begins with `/`
does not take it along. With `!!` the output stays out of the chat. A command ends
after ten minutes, or when you press Ctrl-C. A program that asks something gets no
answer.

`amc sandbox try -- npm test` does the same from your shell, and ends with the exit
code of the command. `amc sandbox try` without a command shows what the fence stops.
AMC runs three fixed commands: a list of the files here, a write outside of the
folder, and a call to a small server that AMC opens on 127.0.0.1 for this. It then
looks itself whether the file is there and whether the call arrived. **Settings**,
**What an AI may do** has a button for the same try, for owners and operators who signed
in. Without an account, use the terminal. The page takes no command.

What AMC refuses:

- a process that an AI started, a script, and a folder in agent mode;
- a folder that this computer does not trust, or whose signed list does not verify;
- every command while commands are off, and a command that the signed list never allows;
- a computer without a fence;
- a command that AMC could not write down, for example because its keys are locked.

Each run leaves a signed row `PERSON_COMMAND`: who, when, how it ended, and the limits
that held. It holds the SHA-256 of the command and never its words or its output. Somebody
who guesses a short command can compare its SHA-256. When the output goes along with a
message, it is part of the record of that chat, as every message is. A connection to an
allowed site leaves its own row, `NATIVE_SHELL_EGRESS`. `amc doctor` says whether this
computer has a fence.

## Read one more folder

An AI works in one folder and its file tools open nothing outside it. An owner can open one more
folder for reading, for one agent: **What an AI may do**, **Read files**, **More folders**,
or in a terminal:

```bash
amc rules folders add ~/projects/api
amc rules folders
amc rules folders remove ~/projects/api
```

`--agent <name>` names another agent than the one of this folder. The agent then has the
tool `folder_read`: it lists that folder, reads a file in it and searches the text of its
files. It changes nothing there. The change is signed and asks for a tick, because what an agent
reads goes to the AI it works with. An open chat stops then. Press **Go on under the new rules** in
it, or start a new one.

In a chat, an AI that needs another folder asks for it. An owner opens it right there with
**Let it read there…**, or with `f` in the terminal, and the chat goes on. In `amc chat`,
`/add-dir ~/projects/api` opens a folder before the AI asks.

AMC looks at each call where the name really leads. A link that leads out of the open folder
does not open, and `.git`, `.amc`, the files that usually hold keys and the names that an
owner closed for the file tools stay closed. The list of a folder leaves them and all links out.
The permission counts for the path that the owner signed. When you put another folder in its
place, the AI can read that one. A link in its place opens nothing.
AMC refuses your home folder as a whole, a folder that programs keep keys in, and every
folder that holds the workspace. When something else stands in the place of the
folder later, nothing opens until an owner opens it again.

A file from there counts as text from outside, so commands that run without a question ask
again after it (see **After the web** below). This opens nothing for commands: what they
can read stands under [Your home folder](#your-home-folder). It does not count for Claude Code or
another program that works under the hooks of AMC. An agent whose own rules keep it in
one folder cannot get another one.

In the signed list this is `folders: [{ path: /home/you/projects/api, agent: default }]`
on the line of `folder_read`, and it needs `version: 4`.

## Test servers

A test often starts a server on this computer and asks it something. On a Mac an owner
can allow that: **What an AI may do**, **Run commands**, **Test servers**, or in a terminal
`amc sandbox servers on`. It is off at first, and `amc sandbox servers off` ends it.

When a command of an AI could not start a server because of this, the chat leads there: on
the page with a link to **Test servers**, in the terminal with this command.

A command may then listen on this computer, reach its own servers, and reach the servers of
other commands of the same chat that still run. Every port on which another program listens
stays closed, and so do the ports of AMC. AMC reads the ports before each command, writes
them into the rules of the fence, and tries from inside whether the fence keeps them
closed. When AMC cannot read them, or one of them answers, the command runs without this
permission and its output says so.

`amc sandbox servers add 5432` opens the port of one program that runs already, such as a
database. AMC refuses its own ports.

What this does not close: a program that begins to listen while a command runs can be
reached by that command. A server that listens on every address of the Mac may be reached
from other devices in your network, unless the firewall of macOS stops it. Open such a server
as `http://localhost:3000` and not with `127.0.0.1`, because a browser sends what it keeps for
AMC to every port of the same address. The signed row of a command says that servers were
allowed and how many ports were closed. AMC does not offer this on Linux.

In the signed list this is `nativeSandbox.localServers: { reach: [5432] }`, which needs
`version: 4`.

## Limits of commands

On the page **What an AI may do**, in the row **Run commands**, an owner also sets:

- On a Mac, whether commands may read the rest of the home folder (`homeReading: closed`
  in `nativeSandbox`). In a folder where they may, the page says so and offers to close it.
- In Pro, under **Limits of commands**, how long a command runs and how many programs it
  starts at once. `times: { usual: 2, longest: 10 }` holds minutes, needs `version: 4`, and
  goes up to ten. The usual time counts when the AI names none. A person can choose less
  for their own chats. The checks of the folder and a command in the background have
  their own time.
- In Pro, under **Values for commands**, which [values of your environment](#a-value-that-your-tests-need) a command gets.
- In Pro, under **After the web**, what happens once a chat read a web page, got the answer
  of another program, read a file from [one more folder](#read-one-more-folder) or ran a command that reached a web site. AMC cannot tell whether such a
  text holds orders for the AI. So commands that a rule lets run without a question ask again until the
  chat ends, also after a restart, and also in a chat that goes on from this one. A yes for
  the whole chat, for one command or for small changes, ends as well, and a new one counts
  until the next such text. The question says why. `afterWeb: usual` in `nativeSandbox` ends that, and asks for a tick.
  `sitesAfterWeb: closed` also closes the open web sites for the commands of such a chat.
  A new chat begins without either. A rule that lets a command run without a question
  counts in the chats of the page, of an editor and of the terminal.

In the row **Change files**, **Keys and passwords** sets `contentGuard`: AMC refuses to write
what looks like a key into a file. It does not look at what a command writes.

Each change is signed, and what makes AMC less strict asks for a tick first.

## What commands reached

`amc sandbox reached` shows which web sites the commands and the web tools of an AI
reached or wanted to reach in the last 7 days: how often AMC let a connection
through, how often it stopped one, and since when the signed rules allow which
sites. Commands of a person are in the list too. **Settings**, **What an AI may do**,
**What commands reached** shows the same list, to everybody who may read the records.
For one chat, use `--session <chat>` or the button **Show web sites** beside the chat
on the page **Live runs**. `--json` prints the same numbers for a program.

```text
$ amc sandbox reached
Commands and web tools reached one web site in the last 7 days. AMC stopped 2 tries.

registry.npmjs.org
  Let through 3 times, stopped twice. By a command of the AI. Last on 24 Dec 2026, 23:55.
```

The list comes from the signed rows `NATIVE_SHELL_EGRESS` and `NATIVE_WEB_EGRESS`,
and AMC checks them first. When a row was changed or is missing, the list begins with
"Somebody changed these rows, or some are missing. Do not rely on this list.", and
the command ends with exit code 1. The rows hold the name of a site and never a page
of it. The list has at most 200 sites and says when there were more.

What the list cannot say stands above it. A command on Linux without an allowed site
has no network at all, so AMC does not see what it wanted. The same goes for commands
from before this version on a Mac. AMC does not know what a command reached that ran
in a container or without the fence. On a Mac, a program that goes around AMC's
filter reaches nothing, and leaves no row.

## Native macOS shell (Seatbelt)

On macOS the native shell runs `/bin/sh` through `/usr/bin/sandbox-exec` with a
profile AMC writes per call. Writes are allowed only to the signed
`writableDirectories`, a private per-call temporary directory (the shell's
`TMPDIR`), the home folder of commands (above) and `/dev/null`. Reads and writes are denied for `~/.ssh`,
`~/.aws`, `~/.config/gcloud`, `~/.azure`, `~/.gnupg`, `~/.kube`, `~/.docker`,
`~/.netrc`, `~/.npmrc`, `~/.pypirc`, `~/.git-credentials`, `~/.config/git/credentials`, `~/.config/gh`,
`~/.cargo/credentials.toml`, `~/.terraform.d`, `~/.terraformrc`, `~/.vault-token`, `~/.okta`,
`~/Library/Keychains`, `~/.amc`, AMC's own home
(`AMC_HOME`: provider credentials, high-water marks, workspace trust; and always
`~/.config/amc`, where the vault passphrase file store kept its entries before
it moved under `AMC_HOME`), the remembered vault passphrase file wherever the
vault resolves it (`AMC_VAULT_REMEMBER_FILE`, else the AMC home), the
credentials file named by `AMC_CREDENTIALS_FILE`, every AMC secret file a
`_FILE` variable names (`AMC_VAULT_PASSPHRASE_FILE`, the bootstrap password
files, `AMC_SESSION_SIGNING_KEY_FILE`, `AMC_NOTARY_AUTH_SECRET_FILE`,
`AMC_POSTGRES_URL_FILE`, `AMC_PKCS11_PIN_FILE`), the credential store the session selected by option
(`--credentials-home`, `--credentials-file`, the SDK's `credentialsHome` and
`credentialsFile`, `amc acp`'s; registered when AMC opens that store, process-wide),
the user `~/.env` layer, the workspace's `.amc` and the signed `readDeny`
paths. Seatbelt also prevents renaming or removing a protected path's writable
ancestors, so a shell cannot move a denied path out of the deny-list. Other
writes inside those directories still follow the signed write grants. All networking is denied, including Unix
sockets such as an SSH agent, with one exception: a program may use socket files
in the private temporary directory of its own command, because tools such as
`tsx` talk to themselves that way. The port of AMC's proxy on localhost is open too.
Without a signed egress allowlist it refuses every site. Every path is resolved first, because Seatbelt
matches real paths only (`/var` is `/private/var`). The shell cannot create hard
links. Mach lookups are limited to five system services (the
temporary-directory helper, logging, notifications, user and group lookups),
and opening apps (`open`), AppleEvents (`osascript`), launchd jobs
(`launchctl`, `at`), and signals to or inspection of processes outside the
shell's own process group are denied, so the shell cannot ask launchd,
LaunchServices or another app to start a process outside the profile. The
environment is `PATH`, `HOME`, `TMPDIR`, `LANG`, the names of your own tools (above) and
the proxy variables; AMC credentials are not passed.

Commands cannot read a terminal (`/dev/tty*`, `/dev/pty*`), except one that the
command made itself. They still see its name and its owner.

`sandbox-exec` reports nothing when it applies a profile, so AMC measures it:
before the command starts, a wrapper inside the profile must fail to write a
probe in the launcher's own directory and succeed in writing a marker in the
private temporary directory. Without both, the command never ran and the
receipt says `confined: false`.

The profile also denies creating or writing named POSIX shared memory, System
V IPC and opening IOKit user clients (power management, displays, devices),
because those are host state outside the write grants.

Limits. Reads outside the deny-list stay open: the shell can read any other
file your user can, because a toolchain loads from all over the filesystem.
The kernel still lets the shell create a System V shared memory segment; it
stays empty, because attaching, writing or removing it is denied. POSIX
semaphores and IOKit registry reads (`ioreg`) stay available. Tools that need
another system service fail closed: keychain lookups (`security`, keychain
credential helpers such as git's `osxkeychain`) and certificate trust through
Security.framework and `trustd` (`security verify-cert`).
`sandbox-exec` is deprecated by Apple; the profile was checked by hand on macOS
26.6.2 (25G83, arm64) and no CI job runs it yet. RLIMIT_NPROC counts every
process of your user that the kernel charges, so the process cap is relative to
that count at launch.

### Resource limits on the native shell

macOS does not charge every process `ps` lists to your RLIMIT_NPROC count. On
macOS 27.2.1 a `ps` count sat about 27 above the kernel's, matching (within two,
in three samples) the persona processes, such as app extensions, that `ps`
lists; so the cap let about 43 processes start for an
allowance of 16. AMC therefore asks the kernel before each capped call: a short
`zsh` search (about 12 forks, about 30 ms) finds the smallest limit at which a
subshell can still fork, and the cap is that count plus `maxProcesses`. If no
limit stops a fork, the kernel is not enforcing RLIMIT_NPROC and the shell
refuses with "The kernel did not enforce RLIMIT_NPROC on this OS", running
nothing; if the count cannot be measured, it refuses with "The kernel's process
count could not be measured". Root is exempt from RLIMIT_NPROC; a root shell's record says no cap
applies. Other processes of your user starting or ending while the command runs
move the effective allowance by the same amount.

The native shell applies no other resource limit. Measured on macOS 27.2.1:

| Limit | macOS kernel | AMC native shell |
|---|---|---|
| Processes (RLIMIT_NPROC) | Enforced | Applied, measured from the kernel |
| File size (RLIMIT_FSIZE) | Enforced | Not applied |
| Open files (RLIMIT_NOFILE) | Enforced | Not applied |
| CPU time (RLIMIT_CPU) | Enforced | Not applied; the wall-clock deadline applies |
| Memory (RLIMIT_AS, RLIMIT_DATA) | Cannot be lowered (setrlimit fails) | Not applied |
| Process count by Seatbelt | No numeric rule; `(deny process-fork)` is all or nothing | Not used |

The Linux native terminal (PTY) applies no process cap. Eval graders ask for
`maxProcesses: 64`; on macOS the generic Seatbelt profile they run under refuses
a process cap and runs nothing, unless the operator passes the unsafe
unconfined-grader opt-in.

## Shell egress allowlist

Without `egress`, the native shell reaches nothing. On a Mac AMC's filter runs all the
same, with an empty list, so each try gets the words below and a signed row.

When a command of a chat could not reach a site, **Open the site…** under the answer opens it
once an owner signs, and the AI tries again. An owner also opens sites on the page
**What an AI may do**, under **Run commands**, **Web sites for commands**, or in a terminal. A ready group opens what one package program needs:

```text
$ amc sandbox sites add npm
Commands can reach: registry.npmjs.org, registry.yarnpkg.com.
A package can run a program of its own while it is installed. It runs inside the fence too.
```

| Group | Sites |
| --- | --- |
| `npm` | `registry.npmjs.org`, `registry.yarnpkg.com` |
| `python` | `pypi.org`, `files.pythonhosted.org` |
| `rust` | `index.crates.io`, `static.crates.io` |
| `github` | `github.com`, `codeload.github.com`, `objects.githubusercontent.com`, `raw.githubusercontent.com`, `release-assets.githubusercontent.com` |

`amc sandbox sites` shows what is open and what commands wanted to reach.
`amc sandbox sites remove npm` closes a group again, and a name such as `example.org` works in
its place. No ready group has a site that is made for uploads or notes. AMC sees the
name of a site and not what goes there, so a command can also send something to a site that
is open. Each change is signed and stands under **Earlier rules**. Open chats of this
folder reach a site that you add, and they end when you take one away. An agent cannot make one: the page asks for an owner, and the command asks
for a person at a terminal. AMC refuses a site that the organisation closes, and an
address inside your own network.

The same list by hand, in the `bash` entry of `.amc/tools.yaml`, before `amc tools sign`:

```yaml
nativeSandbox:
  kind: os-native
  writableDirectories: [workspace/output]
  egress:
    allowHosts:
      - registry.npmjs.org   # exactly this host, ports 443 and 80
      - .github.com          # any subdomain of github.com, not github.com itself
      - 10.0.0.12            # an IP literal, required for a private address
      - 10.0.0.12:8443       # another port needs host:port
```

Entries are lowercase host names, `.suffix` entries or IP literals, each with an
optional `:port` (`[::1]:8080` for IPv6); wildcards and URLs are refused at
signing. A host is matched lowercased and without a trailing dot. An entry
without a port covers only the default port: 443 for HTTPS (CONNECT) and 80 for
plain HTTP. A request whose `Host` header names another site than its target is
refused. Each shell call then starts its own HTTP
forward proxy (CONNECT and plain HTTP) on 127.0.0.1, protected by a per-call
token, and passes it as `HTTP_PROXY`, `HTTPS_PROXY` and `ALL_PROXY` (and their
lowercase forms); the token is scrubbed from output. The proxy refuses a host
that is not listed without a DNS query, resolves a listed host once, refuses it
if any address is loopback, link-local (including 169.254.169.254), private,
CGNAT, documentation, benchmarking, unique-local, multicast or reserved (IPv6
forms that carry such an IPv4 address included; 6to4 and Teredo always) unless
that exact IP literal is listed, and
connects only to the addresses it checked, trying each in turn. Denials answer HTTP 403, and
the command's error output ends with one plain line per blocked host, for example:

```text
amc: blocked a network connection to example.org port 443: example.org is not in the egress allowlist. To allow it, an owner opens What an AI may do, or types in a terminal of their own: amc sandbox sites add example.org.
```

On macOS the proxy also holds its port on `::1`, so the profile's
`localhost:<port>` rule reaches only the proxy. If the proxy cannot start, the
command is not run and no network is opened. Every decision
writes a `NATIVE_SHELL_EGRESS` audit row (`callId`, `host`, `port`, `decision`,
`reason`) before it takes effect; a row that cannot be written denies the
connection. A CONNECT tunnel writes one more row (`reason: "connected"`,
`connectedAddress`) before it answers 200, and closes if that row cannot be written.

curl and git over HTTPS read `http_proxy`/`HTTPS_PROXY`, npm and pip read
`HTTPS_PROXY`. Node's built-in `fetch` reads them only with
`NODE_USE_ENV_PROXY=1`, which the macOS shell sets with the proxy (measured
with Node 22.23; a Node that does not know the variable ignores it, and its
`fetch` connects directly and is denied). Node prints a warning about this variable at each
start. AMC leaves that warning out of the output.
Check other tools' own proxy settings. A tool that ignores the variables, such as git over SSH, cannot
reach the network. The gateway forward proxy uses the same host decision
(`decideEgress`, through `resolveAndCheck`): it resolves a listed name for every
connection and connects only to an address it checked. This is available on macOS and, through the relay above,
on Linux (not yet run on a Linux host).

### Narrowing the list for one session

Code that governs a session may shrink the shell's list for that session only:
`narrowSessionEgress(sessionId, hosts)` (`src/sandbox/egress/sessionEgress.ts`).
A destination must then match the signed list and every narrowing, so a
narrowing never adds a host, and a second call can only shrink further. It
applies to native shell calls of that session, lasts for the AMC process, and a
new session uses the signed list again. Nothing calls it yet.

### Other confined commands (generic Seatbelt profile)

On macOS, the generic sandbox runner used outside the native shell (for example
by eval graders) also denies all networking, Unix sockets included, and limits
Mach lookups the same way as the shell profile. A caller with a signed
allow-list gets the same per-call proxy. It still confines writes and the
network only: a caller asking for a read deny-list or a process cap is refused
with nothing run.

### Windows runner prototype (P2-14)

The native Windows shell remains refused, including unsafe opt-ins. The cut-first Windows runner prototype is standalone and unregistered; it does not add a native backend or Windows shell permission. Its fake token/launcher API exercises protocol and refusal logic only. Even a valid fake result reports `confined:false`, has no enforcement object, does not prove tree exit and carries no real command exit.

Live Windows containment is **not measured: no Windows host**. The proposed research note and ADR017 require Sid review, read Microsoft primary sources and real Windows escape evidence before any enablement decision. This is a no-go for enablement on present evidence, not a conclusion that a Windows boundary is impossible. Existing Linux/macOS and platform qualification results do not qualify this prototype as a Windows boundary.

## Command

```bash
amc sandbox run --agent salesbot --route http://127.0.0.1:3210/openai -- node agent.js
```

Use `--image` or the `image` field on `POST /api/v1/sandbox/run` and `POST /api/v1/sandbox/docker-args` to choose the container image. Omitting the field or sending `null` selects `node:20-alpine`.

AMC checks that the argument starts with a letter or digit and uses only letters, digits, `.`, `_`, `-`, `/`, `:` and `@`. A bracketed IPv6 registry may precede that name, with an optional numeric port, as in `[::1]:5000/team/agent:1.2`. Both routes return 400 for values outside these rules. A successful preview shows which arguments AMC would pass to Docker. Docker still checks image syntax and availability.

Optional proxy:

```bash
amc sandbox run --agent salesbot \
  --route http://127.0.0.1:3210/openai \
  --proxy http://127.0.0.1:3211 \
  -- python app.py
```

## What It Records

`SANDBOX_EXECUTION_ENABLED` audit evidence includes:

- agentId
- image name/hash (best effort)
- command and args
- `envKeys`: the names of the variables passed into the container (never their values) and, for `amc adapters run --mode SANDBOX`, the `leaseId` of the lease among them
- `sandboxBackend` (`docker`) and `confinementReceiptSha256`, the sha256 of the canonical attestation fields above

Readers (the governor's trust summary, `requireSandboxForExecute` and the high-risk level-5 cap) count only a `SANDBOX_EXECUTION_ENABLED` row that names its backend and receipt digest; a row without them reads as absent. `amc assurance run --mode sandbox` (the default mode) writes the row only when the assurance process is measured OS-confined (`sandboxBackend: process-confinement`, with the measurement and its digest); an unconfined run writes no row, prints that it ran unconfined, and is never labelled `OBSERVED_HARDENED`.

The container receives only the variables named in `envKeys` plus the gateway route variables; values reach docker through its inherited environment, never its argv. `amc adapters run --mode SANDBOX` exits with the container's exit code.

## Network Behavior

- Sandbox creates a per-run Docker `--internal` bridge network (internet egress blocked by Docker network policy).
- The agent container is attached only to that internal network and receives gateway route env vars.
- When `--route`/`--proxy` points to localhost, AMC rewrites to `host.docker.internal` for container access.
- Direct internet egress is blocked; network intent outside policy is captured as audit evidence when proxy mode is used.
- With gateway proxy allowlist enabled, blocked outbound attempts produce `NETWORK_EGRESS_BLOCKED` audits.

## Why It Matters for Scoring

Level 5 is not evaluated in this version: it needs a scoped attestation from a registry under pinned trust, and no registry issues one yet (see [SCORING_METHODOLOGY](SCORING_METHODOLOGY.md)). The runner also keeps a cap for high-risk agents and questions: without `SANDBOX_EXECUTION_ENABLED` evidence in the window, a level-5 result is capped. While level 5 is not evaluated, that cap changes no result.
