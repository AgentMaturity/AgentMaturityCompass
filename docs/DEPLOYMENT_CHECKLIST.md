# AMC Production Deployment Checklist

Complete these checks before going live. Every item is a real `amc` command.

## Infrastructure

- [ ] Node.js 22 or 24 LTS. `node --version`
- [ ] AMC installed and built. `amc --version`
- [ ] Strict workspace health check passes. `amc doctor --strict`

## Workspace Initialization

- [ ] Workspace initialized. `amc init` or `amc setup --demo`
- [ ] Fleet configured. `amc fleet init`
- [ ] Agents registered. `amc agent add`

## Security & Vault

- [ ] Vault initialized. `amc vault init`
- [ ] Vault status healthy. `amc vault status`
- [ ] Provider keys stored in vault (zero-key agents)

## Governance & Policy

- [ ] Ops policy signed. `amc ops init && amc ops verify`
- [ ] Action policy created. `amc policy action init && amc policy action verify`
- [ ] Approval policy created. `amc policy approval init && amc policy approval verify`
- [ ] RBAC configured. `amc user init --username <owner> && amc user add --username <admin> --role OWNER`
- [ ] Runtime Firewall policy signed. A new workspace starts with one in the mode `warn`. An older one needs `amc firewall enable` (add `--mode block` to enforce). Without a policy every native tool call is denied and `amc doctor --strict` fails.

## Trust & Anti-Cheat

- [ ] Notary initialized. `amc notary init`
- [ ] Notary running. `amc notary start`
- [ ] Trust status verified. `amc trust status`

## Assurance

- [ ] Assurance initialized. `amc assurance init`
- [ ] All packs pass. `amc assurance run --all`
- [ ] Assurance scheduler enabled. `amc assurance scheduler enable`

## Transparency & Compliance

- [ ] Transparency log initialized. `amc transparency init`
- [ ] Transparency verified. `amc transparency verify`
- [ ] Compliance framework loaded. `amc compliance init`
- [ ] Compliance verified. `amc compliance verify`

## Backup & Operations

- [ ] Set `AMC_BACKUP_PASSPHRASE_FILE` to a private file outside the workspace. Keep it separate from the [backup](BACKUPS.md).
- [ ] From the workspace, make the first copy on protected storage with `amc backup create --workspace . --out <backup-dir>/first.amcbackup`. Use an absolute path.
- [ ] Check it with the auditor key you saved separately. Run `amc backup verify <backup-dir>/first.amcbackup --pubkey <recorded-auditor.pub> --checkpoint-workspace .`.
- [ ] Budgets configured. `amc budgets init && amc budgets verify`
- [ ] Alerts configured. `amc alerts init && amc alerts verify`

## Studio & Gateway

- [ ] Studio starts cleanly. `amc up`
- [ ] Studio health check. `amc studio ping`
- [ ] Gateway config valid. `amc gateway verify-config`

## Verification

- [ ] Full verification passes. `amc verify all --json --expect-monitor <monitor sha256>`, where `<monitor sha256>` is the output of `shasum -a 256 .amc/keys/monitor_ed25519.pub`, recorded outside the workspace when you created it. Without a pin (this flag, `AMC_EXPECTED_MONITOR_FINGERPRINT` or a trust list), the ledger check fails as unanchored.
- [ ] For the smoke test, run `node dist/cli.js e2e smoke --mode local --json` from the root of a built source checkout. It starts the checkout's `dist/cli.js` and packs a release bundle from its lockfile, so it fails from an installed package. With an installed package, the operator checks are `amc doctor --strict` and the pinned `amc verify all` above.

### Scheduled verification

Run the pinned check on a schedule, **inside** the deployment: on the host that runs Studio, with `docker exec <container>`, or with `kubectl exec deploy/<amc deployment> -- …`. `amc verify all` checks the current directory, and the image's working directory is `/workspace`, not the workspace: run it in `/data/amc` (the image's `AMC_WORKSPACE_DIR`, and the Helm chart's `workspace.mountPath`). A scheduled run has no terminal, so it cannot use a remembered passphrase: give it the vault passphrase as each line below does, or it reports the encrypted payloads as not evaluated and exits 1.

```bash
amc verify all --json --expect-monitor <monitor sha256>
```

- Docker: a cron line on the host, every 30 minutes, that alerts on failure. It reads the container's secret file (`AMC_VAULT_PASSPHRASE_FILE`) into the variable for this one command, as [the Compose runbook](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/COMPOSE.md) does:
  ```cron
  */30 * * * * docker exec -w /data/amc amc-studio sh -c 'AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")" amc verify all --json --expect-monitor <monitor sha256>' > /var/log/amc-verify.json 2>&1 || <your alert command>
  ```
- Plain host: point `AMC_VAULT_PASSPHRASE_FILE` at a file the cron user owns, mode 0600 or 0400, holding the vault passphrase (or a root-owned file the cron user cannot change, on a path it cannot write; see [VAULT.md](VAULT.md)). `amc` refuses a group- or world-writable file and a file the cron user could replace, such as a symlink or a readable file in its own directory, and then reports the payloads as not evaluated:
  ```cron
  */30 * * * * cd <workspace> && AMC_VAULT_PASSPHRASE_FILE=<passphrase file> amc verify all --json --expect-monitor <monitor sha256> > /var/log/amc-verify.json 2>&1 || <your alert command>
  ```
- Kubernetes: a `CronJob` that runs `kubectl exec` against the running pod, under a Role that may only read pods and deployments and exec into pods. The chart mounts the passphrase as a read-only secret volume, which `amc` accepts as `AMC_VAULT_PASSPHRASE_FILE`; the command below still reads the file into the variable, as on Docker, which works on every release:
  ```yaml
  apiVersion: batch/v1
  kind: CronJob
  metadata: { name: amc-verify, namespace: amc-system }
  spec:
    schedule: "*/30 * * * *"
    concurrencyPolicy: Forbid
    jobTemplate:
      spec:
        backoffLimit: 0
        template:
          spec:
            serviceAccountName: amc-verify
            restartPolicy: Never
            containers:
              - name: verify
                image: bitnami/kubectl:<pinned tag>
                command: ["kubectl", "exec", "-n", "amc-system", "deploy/<amc deployment>", "--", "sh", "-c",
                          "cd /data/amc && AMC_VAULT_PASSPHRASE=\"$(cat \"$AMC_VAULT_PASSPHRASE_FILE\")\" amc verify all --json --expect-monitor <monitor sha256>"]
  ---
  apiVersion: rbac.authorization.k8s.io/v1
  kind: Role
  metadata: { name: amc-verify, namespace: amc-system }
  rules:
    - { apiGroups: [""], resources: ["pods"], verbs: ["get", "list"] }
    - { apiGroups: [""], resources: ["pods/exec"], verbs: ["create"] }
    - { apiGroups: ["apps"], resources: ["deployments"], verbs: ["get"] }
  ```
  Bind the Role to the `amc-verify` service account with a RoleBinding. The job execs into the Studio pod instead of mounting the data itself: the workspace claim (`workspace.persistence`, ReadWriteOnce, one replica, `Recreate`) cannot be attached by a second pod, and the `amcHomeState` claim holds this machine's anti-rollback marks, not the ledger, so a separate pod without it would accept a rolled-back revocation list. Never switch the workspace claim to ReadWriteMany or NFS: the ledger is SQLite in WAL mode and needs one host.
- A failed check also opens one entry in AMC's own list of problems and tells a connected message channel ([A check of the records failed](TROUBLESHOOTING.md#a-check-of-the-records-failed)). Keep your own alert: whoever controls the workspace can change that list too.
- Exit codes of `amc verify all`; alert on any non-zero exit, and read the reason in the JSON's `checks[].details`:

  | Exit | Meaning |
  | --- | --- |
  | 0 | PASS: every check passed and the ledger is anchored to the pinned monitor key |
  | 1 | FAIL; INCOMPLETE (a critical check was skipped, such as a ledger check whose payloads were not evaluated because the run had no vault passphrase, even with `--allow-unanchored`); or UNANCHORED without `--allow-unanchored` |
  | 2 | integrity verified but untrusted: UNANCHORED and accepted only by `--allow-unanchored` |

- While Studio runs, the ledger check passes and names open sessions (the gateway's own, requests in flight, running tools), for example `1 session open: <id> (gateway; last signed activity 3 min ago). An open session is the running writer's own; nothing is claimed about how it ends.` That line is normal. A run without the vault passphrase reports no tampering either: `ledger-hash-chain` is `SKIP` with `<n> payloads not evaluated: the key that opens them is out of reach in this process (vault locked: …)`, still naming the open sessions, the status is `INCOMPLETE` and the exit code 1; give the job the passphrase as above. A `missing seal` is not normal: a crashed gateway session is sealed by the running Studio within about 10 minutes; any other `missing seal` is in [the evidence-corruption runbook](runbooks/evidence-corruption.md).

#### Open sessions and what verification cannot see

- **The liveness rule.** A session is sealed when its writer finishes. An unended, unsealed session is open only while its last signed row is between 0 and 15 minutes old at the verification time; a row dated in the future does not count. A session with no signed row yet is open only in the first minute after its recorded start, which is not signed (the moment between a writer opening a session and writing its first row), and is named `no signed row yet`. Any other unended or unsealed session is a `missing seal`, and when any row fails verification no session counts as open. A copy is judged at its signed time when that is trusted: a bundle at its export time when its manifest and files verify under an admitted signer; a certificate at its issue time when its signer is admitted and its signature covers the carried ledger and blobs (a certificate issued before this release does not, and is judged at the real time); a restored backup at its creation time when the backup verified as trusted; otherwise at the real time.
- **The heartbeat.** When the gateway's session has been idle for 5 minutes (checked every minute) the gateway signs one payload-less heartbeat row, so a running gateway's session never ages past about 6 minutes. Heartbeat rows and crash-recovery markers never count toward scores.
- **Rows of an open session** can be removed by anyone who can write the workspace until the session is sealed: an unsealed session has no seal to contradict its newest rows.
- **The remembered passphrase.** On a local install any process of the same OS user can open the vault from the remembered passphrase, so the heartbeat, like every signed row, is unforgeable only by a writer without the passphrase.
- **An erased seal.** A session whose end and seal were erased reads as open until its last signed row is older than 15 minutes, and is named in the verdict meanwhile. A gateway session that a later gateway start witnessed as sealed fails at once: `Session <id> was sealed (witnessed by gateway start <event>) but its seal is missing`.
- **An erased seal with deleted rows.** A sealed gateway session whose seal was erased and whose newest rows were deleted (with the database triggers dropped) before the next gateway start reads as a crash and is re-sealed as interrupted by the next sweep, with a visible `interrupted-sealed` marker. The start event that follows witnesses it, so the same tampering after that restart is caught. Bridge request sessions are not witnessed: an erased bridge seal is re-sealed with a marker.
- **`amc verify --repair` and a missing seal.** A sealed session whose seal was erased and whose newest rows were deleted (possible only while they end the ledger) reads exactly like a crashed one, and nothing signed in the ledger tells the two apart. `--repair` therefore states that limit, seals only after a typed confirmation, and records each seal with a signed `interrupted-sealed` marker. A signed ledger checkpoint (`time.tsa` in `.amc/amc.config.yaml`) is the only evidence: a session that started before the latest checkpoint is never sealed by `--repair`, nor is any session when the ledger no longer holds that checkpoint's head or records a timestamped checkpoint whose file is gone; the plan proposes archiving instead. Without checkpoints only the typed confirmation stands before the seal. Checkpoint files live in the workspace too: deleting the newest ones together with every row after them leaves nothing to refuse, so anchor them externally (`transparency.anchors`) to keep a record outside it.
- **A whole-workspace rollback** is detected only by the transparency log (`amc verify all`) and by external anchoring (`amc session anchor`, `amc transparency merkle …`), not by `amc verify` alone.
- **A stop without grace.** A container stopped without a graceful shutdown (`docker rm -f`, or a stop shorter than Studio's 10-second API drain) leaves an interrupted gateway session that the next start seals with a visible marker. The Compose file gives Studio `stop_grace_period: 40s`; the Helm chart's 30-second default and `deploy/k8s/deployment.yaml` (40 seconds) also outlast the drain.

## Optional: Enterprise

- [ ] SSO/OIDC configured. `amc sso configure oidc --host-dir <host-dir> ...`
- [ ] SCIM provisioning. `amc scim init --host-dir <host-dir> --token-name <name>`
- [ ] Audit binder. `amc audit init`
- [ ] Federation. `amc federate init`
- [ ] Agent Passport. `amc passport init`
