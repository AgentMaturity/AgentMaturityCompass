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

`amc harness show` lists the workspace part and its digest. The model, the prompt, the tools offered and the loop
settings are fixed only when a session starts (they depend on how it is started), so the full harness digest is in the
session's own record. The workspace part digest that `show` prints equals the workspace part of a session started
without changes in between.

`amc harness diff` lists the parts that changed, by name. Some parts are summaries of others (the tools offered to the
model move when a skill or an MCP server changes, for example); such a part is listed as "also moved because of those
changes" rather than as a separate change. Comparing a `show` file with a session compares the workspace part only.

`amc harness verify` reads the session's record, recomputes the workspace part now, and names what no longer matches.
It exits 1 when something no longer matches.

Before a session's record is used, `diff` and `verify` check the session's signed history (the same chain and signature
checks `amc agent-loop verify` runs, without a trust anchor). A session that does not check out is reported, and its
record is not used. Every digest these commands print is recomputed from the record, never taken from what the row
says about itself.

This is unrelated to `amc agent harness`, which runs a simulated improvement loop.

## What the record names

Workspace part (read from the workspace and this machine):

| Part | What is recorded |
|---|---|
| AMC version | the version number |
| Folder trust | whether this machine trusts the folder, and why |
| Instruction files | each loaded file (`AGENTS.md` and the like) and its imports: path in the folder and fingerprint |
| Hooks | whether the folder's hooks run, their status, and the trust mark of the hooks file and its scripts |
| Skills | each offered skill: name, tier (signed, reviewed, unreviewed), where it comes from, fingerprints |
| Tools policy | fingerprint of the signed `.amc/tools.yaml` (this also covers the checks run when the agent stops) |
| Action policy, approval policy, budgets | fingerprints of the three files |
| Compiled policy | the active compiled policy and plan fingerprints, or none |
| Organisation floor | its policy name and a fingerprint of its rules; a re-signed copy of the same rules is the same harness |
| MCP servers | each configured server: scope, name, fingerprint of its file |
| Sub-agent definitions | one fingerprint over all of them |
| Agent files | the fingerprint the Enforce resource manifest keeps for the agent's files |
| Shell sandbox | whether the shell would run confined on this machine |

Session part (fixed when a session starts): the model and fallback routes, the provider settings (effort, thinking,
maximum tokens), the loop settings (step limits and compaction), the system prompt sections, the tools offered to the
model, and the composition digest (approval mode and plugins).

Where a part could not be read, the record says so with a short code instead of a value, and the session goes on.

## In the session history

Each time a session is composed (when it opens and on every resume, so every chat turn) AMC builds the record and,
when its digest differs from the session's last one, writes it as a signed row beside the composition record, before
the first model request. A harness that changed between two turns of one session leaves a second row.

- `amc session show <id>` names the session's harness digest(s); `--json` lists them under `harness`.
- `amc agent-loop verify <id>` prints a `harness record` line.
- A4 Review names the harness digest each build session ran with.

Sessions from before harness records have none and read as "no harness record". They still verify and resume.

## How it relates to the other records

The record points at fingerprints AMC already keeps instead of replacing them. Resume still compares the composition
digest, so a floor, skill or hook change does not stop a session from resuming. The agent version manifest used for
lifecycle approvals is unchanged, so a skill review or a re-signed floor does not suspend a governed agent. The
Enforce resource manifest and the A4 build fingerprints are unchanged; the record references the former, and A4 Review
names the record.

## Limits

- Run limits given with `--stop` and the built-in loop guards are not separate parts: the guards change only with the
  AMC version, and `--stop` limits are recorded where a limit is reached.
- The skills part lists the skills of the default skill folders; a session started with `--credentials-home` may read
  skills from another home.
- MCP servers are the configured ones; which ones a session mounted shows in "tools offered to the model".
- A change made while a single run is going is recorded at the next composition (the next resume or chat turn).

See also: [Organisation floor](MANAGED_POLICY.md).
