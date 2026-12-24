# DOCTOR

`amc doctor` is AMC's deterministic, context-aware local troubleshooting command.

## Commands

```bash
amc doctor
amc doctor --json
amc doctor --strict
amc doctor --strict --json
# Explicitly allow notary signing and gateway model requests (charges may apply):
amc doctor --live-probes
# Print a text for somebody who helps:
amc doctor --report
```

## Readiness modes

### Install readiness

When the current directory does not contain an `.amc` workspace, the default command verifies the installed CLI and Node runtime. It reports `mode: "INSTALL"`, marks the absent workspace as informational, skips workspace signatures and Gateway checks that cannot exist yet, and exits zero when the installation is healthy.

Run `amc` to initialize the workspace. In a terminal it then shows the start menu ("Just show my score" generates the first evidence result); elsewhere it generates that result directly. [Troubleshooting](TROUBLESHOOTING.md#first-run-problems) lists the first-run messages doctor does not cover.

### Workspace readiness

When `.amc/amc.config.yaml` exists, doctor reports `mode: "WORKSPACE"` and runs the local workspace checks below. Missing or invalid required configuration still fails closed. Default doctor does not contact the notary, sign a diagnostic digest, issue a diagnostic lease or send gateway model requests, even when Studio is already running. Local adapter version detection may run.

### Strict readiness

CI, deployment, and production runbooks should use:

```bash
amc doctor --strict --json
```

Strict mode requires an initialized workspace. In an uninitialized directory it emits one bounded `workspace-initialized` failure, points to `amc`, and exits one. Text and JSON use the same `ok` value and exit status.

`--strict` does **not** grant live-probe consent. `--live-probes` explicitly enables
the existing configured-notary health/signing checks and gateway model requests;
it may consume provider credits. JSON reports `liveProbes` and each executed or
skipped check. Unavailable probes are not counted as passing. Live gateway HTTP
requests have an absolute five-second deadline per request, including stalled
response bodies. A 4xx/5xx response, timeout or truncated response is a failed
probe, not proof the lease carrier worked. Even 2xx is only a completed request,
not independent proof of lease enforcement or task correctness.

The native SQLite check opens, queries and closes an in-memory database, so a
JavaScript wrapper that loads while its native addon has the wrong ABI cannot
establish PASS. It does not open or repair the workspace's database. Failure names
the rebuild/reinstall action without echoing raw dependency errors. A doctor pass
is not a governed-turn receipt, complete platform acceptance or release gate.

## What doctor checks

1. Node runtime version (`>=20`)
2. Workspace initialization state
3. Studio running status
4. Vault lock status
5. Signature status:
   - `action-policy.yaml`
   - `tools.yaml`
   - `budgets.yaml`
   - `approval-policy.yaml`
   - `adapters.yaml`
6. Gateway route mount checks:
   - `/openai`, `/anthropic`, `/gemini`, `/grok`, `/openrouter`, `/local`
7. ToolHub denylist sanity (`.amc` path access must be denied)
8. Lease carrier live checks (only with `--live-probes` and Studio running):
   - `Authorization: Bearer <lease>`
   - `x-api-key: <lease>`
9. Built-in adapter detection (`amc adapters detect`)
10. Control notes, read only from files that verify (a signed Action Policy, a signed `tools.yaml`, a `hooks.json` this machine trusts):
   - `control-review-overdue` (WARN): controls whose `reviewBy` date has passed, the first five by name with their dates. Review each one, then change or remove its `reviewBy` and sign or trust the file again (`amc fix-signatures`, `amc tools sign`, `amc native-extension hooks trust --sha256 <value>`).
   - `control-reasons` (INFO): how many controls record no reason (`why`). It has no fix hint, because no control AMC ships records a reason. The notes themselves change no allow or deny decision.

11. Open secret files (`amc-secret-files`): a warning that names the secret files in `.amc` that other accounts on the computer can open. The row is there only when AMC finds one, and `amc doctor-fix` closes them.
12. Room on the disk (`disk-space`): a warning below the limit of the readiness check (`AMC_MIN_FREE_DISK_MB`, 1024 MB when you set none), a failure below 100 MB.

Doctor prints what needs a look first: one plain sentence for each problem, and the command that helps. The PASS/FAIL/WARN rows with their direct fix hints follow.

In the browser, open **Settings**, choose **This computer** and press **Check this AMC**. The same sentences stand under the result, each with its command to copy. Choose Pro to see every row.

## A report for somebody who helps

An owner presses **Make a report** on the same page, reads the text, and saves or copies it. In a terminal, `amc doctor --report` prints the same text. It holds the version of AMC and Node.js, the system, the rows that need a look and at most 200 lines from the end of the log. AMC takes out what looks like a key, a password, a sign-in link or a mail address, and writes `~` for your home folder. Read it before you pass it on. AMC sends it nowhere. `amc logs` still prints the log as it is.

In the chat in a terminal, `/doctor` shows what needs a look, `/bug` (also `/feedback`) prints the report and `/changelog` (also `/release-notes`) says what is new. None of them goes to the AI.

## Repairs

Some things AMC can put right by itself. An owner who is signed in on the computer sees them under **AMC can put this right** and presses **Repair this AMC**. In a terminal, `amc doctor-fix` does the same, and `amc doctor-fix --dry-run` lists them first.

AMC can:

- add the missing file that keeps its secrets out of Git
- close files with secrets, and the folder with your keys, to other people on the computer
- make a new short-lived pass for starting AMC when the old one does not check out

None of these removes a file, signs a rule or opens anything. On the page AMC writes a signed record (`WORKSPACE_REPAIRED`) before it repairs, and repairs nothing when it cannot write it. `amc doctor-fix` also adds missing folders and removes broken links and old cache files, as it did before. The preview names the folders and the links, says how many cache files there are, and changes nothing. An AI agent cannot start a repair of these secrets.

## Diagnostic output boundaries

- Doctor never prints vault passphrases.
- Doctor never prints lease tokens.
- Doctor never prints provider secrets.
- Doctor bounds configuration errors and replaces the current workspace path with `.`.

## Common fix flow

```bash
amc up                 # in a terminal: offers the saved vault passphrase or asks for it
amc fix-signatures
amc adapters init
amc adapters verify
```
