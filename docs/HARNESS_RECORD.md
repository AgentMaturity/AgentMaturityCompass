# Harness record

The **harness** of an agent is everything around the model that shapes what the agent does: which model it talks to
and with which settings, its system prompt and instruction files, the tools it is offered and the policies that
govern them, the hooks that run, the skills it can load, its MCP servers and sub-agents, the organisation floor, and
the version of AMC itself.

AMC keeps one **harness record** per session: a small list that names each of those parts by a digest (a fingerprint
of its contents) or an identifier. The fingerprint of the whole record is the **harness digest**.

- Two sessions with the same harness digest ran the same harness.
- When two digests differ, `amc harness diff` names exactly which parts changed.
- The record holds fingerprints and names only. It never holds a prompt, a hook command, a server's settings or
  secrets, or the text of a skill.

A harness record says what was configured. It does not say the agent behaved well, and a digest is no evidence about
a run that recorded a different one.

## Commands

```bash
amc harness show                # this workspace's harness, as a session started now would see it
amc harness show --json > h.json
amc harness diff <a> <b>        # each of a and b is a session id, a harness digest, or a file from show --json
amc harness verify <session>    # does this workspace still match what that session ran with?
```

`amc harness show` lists the workspace part and its digest. Give it the same `--agent` and `--credentials-home` as the
session you compare with: a credentials home brings its own skills, sub-agent definitions and MCP servers. Without the
flag, the skills accepted in AMC's own home count, as they do in a session. The model,
the prompt, the tools offered and the run settings are fixed only when a session starts (they depend on how it is
started), so the full harness digest is in the session's own record. The workspace part digest that `show` prints
equals the workspace part of a session started with the same flags and without changes in between. It also prints
one line labelled "rule targets": how many commands and hosts `amc shield scan-config` read from the instruction files
and checked, and how many of them are refused (`ruleTargets` in `--json`). That line is shown beside the record and is
not part of it, so no digest includes it.

`amc harness diff` lists every part whose value differs, by name, and nothing else: it does not guess which change
caused which. Some parts are summaries that move together with others. For example, starting a session with `--plan`
after adding a skill is listed as "skills, tools offered to the model, plan mode", and `--approve-tools READ_ONLY` as
"system prompt, composition, approval gate". Comparing a `show` file with a session compares the workspace part only.
Each argument is read as a session id or a harness digest first; it is read as a file only when it looks like a path
(`./h.json`, an absolute path, or a name with an extension) or with `--file`.

`amc harness verify` reads the session's record, recomputes the workspace part now with the same skill folders and
credentials home the session used, and names what no longer matches. It exits 1 when something no longer matches.

Before a session's record is used, `diff` and `verify` check the session's signed history (the same chain and signature
checks `amc agent-loop verify` runs, without a trust anchor). A session that does not check out is reported, and its
record is not used. Every digest these commands print is recomputed from the record, never taken from what the row
says about itself.

These commands only read. They never record folder trust or anything else, even with `AMC_TRUST_WORKSPACE=1`. This is
unrelated to `amc agent harness`, which runs a simulated improvement loop.

### Auditing a repository's setup

`amc harness audit [--model <id>] [--json]` prints one line per finding, each critical or recommended:

| Area | Level | Code | When |
|---|---|---|---|
| instructions | critical | `instruction-file-omitted` | the loader leaves an instruction file at the root, or one it imports, out (for example over its 64 KiB cap) |
| instructions | critical | `instruction-files-differ` | two loaded instruction files at the root differ (local overlays such as `AGENTS.local.md` are not compared, nor a file that holds only import lines such as `@AGENTS.md` for files it imports) |
| instructions | recommended | `claude-md-without-agents-md` | `CLAUDE.md` is there and `AGENTS.md` is not |
| instructions | recommended | `instructions-over-quarter-window` | with `--model` naming a model in AMC's catalog: the loaded files' bytes divided by 4 (an estimate of tokens) exceed a quarter of its context window |
| verification | critical | `no-signed-checks` | the signed `.amc/tools.yaml` lists no `afterEdits` checks, or there is no `.amc/tools.yaml` |
| verification | recommended | `rule-targets-not-refused` | a command or host read from the instruction files is not refused by the signed tools policy |
| scope | recommended | `folder-not-trusted` | the folder is not trusted on this machine, so those commands were not checked |
| state | recommended | `no-progress-file` | there is no `PROGRESS.md` |
| lifecycle | recommended | `no-decisions-folder` | there is no `docs/decisions` folder |

The output also says that local overlay files are not compared. It exits 0 with no critical finding and 1 with any. It exits 2, with the reason, when the folder cannot be read or
`.amc/tools.yaml` does not verify. A folder fresh from `amc init --coding --kit` has the critical finding
`no-signed-checks` (`amc tools checks suggest --write` adds checks), and also `folder-not-trusted` when init ran
without a terminal and so recorded no folder trust. It changes no file in the workspace and runs no check command.

## What the record names

Workspace part (read from the workspace and this machine):

| Part | What is recorded |
|---|---|
| AMC version | the version number |
| Folder trust | whether this machine trusts the folder (why is kept beside the record, not in its digest) |
| Instruction files | each loaded file (`AGENTS.md` and the like) and its imports: path in the folder and fingerprint |
| Hooks | whether the folder's hooks run (folder trust and the organisation floor decide), their status, and the trust mark of the hooks file and its scripts |
| Skills | each skill the session is offered (from the folder's own skill folders and AMC's home, or the credentials home it names; a sub-agent's only its own): name, tier (signed, reviewed, unreviewed), where it comes from, fingerprints. Reviewing a skill changes its tier, so a review alone changes the harness |
| Tools policy | fingerprint of the signed `.amc/tools.yaml` (this also covers the checks run when the agent stops) |
| Action policy, approval policy, budgets | fingerprints of the parsed files, so line endings, comments and key order do not count; a missing approval policy counts as the default one AMC writes |
| Compiled policy | the active compiled policy and plan fingerprints, or none |
| Organisation floor | its policy name and a fingerprint of its rules; a re-signed copy of the same rules is the same harness |
| MCP servers | each configured server: scope, name, fingerprint of its parsed file; none when the organisation floor turns servers off |
| Sub-agent definitions | one fingerprint over all of them, including the credentials home's |
| Agent files | the fingerprint the Enforce resource manifest keeps for the agent's files; past 5,000 files or 64 MB it is recorded as "too many to fingerprint" with the counts |
| Shell sandbox | whether the shell would run confined on this machine |

Session part (fixed when a session starts): the model and fallback routes, the provider settings (effort, thinking,
maximum tokens), the loop settings (step limits and compaction), the system prompt sections, the tools offered to the
model, the composition digest, and these run settings, each by name: plan mode, approval mode, approval gate
(`--approve-tools`), stop limits (`--stop`), turn guards, checks when the agent stops, validation checks, model request
retries, delegation bounds, the shell decision (including an unconfined opt-in), tool dispatch mode, tools mode, a
loaded skill's tool filter, and for a sub-agent the definition it runs (name, where it comes from, fingerprint).

Where a part could not be read, the record says so with a short code in that part only (for example a named pipe or a
link in place of a policy file, a file over 1 MB, or an instruction file path too long to record), and the session goes
on. AMC reads each such file without following links and without waiting on it.

## In the session history

Each time a session is composed (when it opens and on every resume, so every chat turn) AMC builds the record and,
when its digest differs from the session's last one, writes it as a signed row beside the composition record, before
the first model request. Before each later model request it reads the workspace part again and writes a new row, with
the same session part, when it moved. A problem is written once until a good record follows.

- `amc session show <id>` names the session's harness digest(s); `--json` lists them under `harness`.
- `amc agent-loop verify <id>` prints a `harness record` line.
- A4 Review names the harness digests each build session ran with, keeps problems apart, and says "none" for a session
  with no record (one from before harness records, or one whose composition wrote none; the rows cannot tell these
  apart).

Sessions from before harness records have none and read as "no harness record". They still verify and resume.

## How it relates to the other records

The record points at fingerprints AMC already keeps instead of replacing them. Resume still compares the composition
digest, so a floor, skill or hook change does not stop a session from resuming. The agent version manifest used for
lifecycle approvals is unchanged, so a skill review or a re-signed floor does not suspend a governed agent. The
Enforce resource manifest and the A4 build fingerprints are unchanged; the record references the former, and A4 Review
names the record.

## Limits

- MCP servers are the configured ones; which ones a session mounted shows in "tools offered to the model".
- Run settings are read from the run's own options on every run composed like `amc agent-loop run`; tool dispatch
  mode, tools mode and a skill's tool filter are filled in by `amc agent-loop run` only. Sessions started through ACP,
  the SDK or Studio record the settings their composition knows (checks when the agent stops, validation) and leave the
  others empty.

See also: [Organisation floor](MANAGED_POLICY.md).
