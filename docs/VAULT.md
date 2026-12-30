# VAULT

AMC stores signing private keys encrypted at rest in a local vault.

Vault files:
- `.amc/vault.amcvault`
- `.amc/vault.amcvault.meta.json`

Private keys are not kept in plaintext key files.

## If the passphrase is lost

Check the configured secret store and any authorized recovery copy first. If every copy is gone and the vault is locked, AMC cannot reset the passphrase or recover the signing keys from the vault file. The backup password decrypts the archive only. Restoring that archive still requires the vault passphrase. A fresh vault starts a different signing identity. Preserve the old records, public keys and trust pins so earlier signatures can still be checked. The throwaway vault test in `tests/backupQualification.test.ts` exercises both passwords separately.

The password of a console account is another secret. A recovery code can replace that password ([Forgot your password?](CONSOLE.md#forgot-your-password)), but only while the vault opens. It never replaces the vault passphrase.

## Commands

```bash
amc vault init
amc vault unlock       # check the passphrase; the vault stays unlocked only while this command runs
amc vault lock
amc vault status
amc vault rotate-keys
amc vault passphrase   # change the passphrase; the keys stay the same
amc vault forget       # remove the remembered passphrase for this workspace
```

If vault is locked, signing commands fail with an actionable error.

## CI / Non-interactive

Set passphrase via environment variable:

```bash
export AMC_VAULT_PASSPHRASE='<passphrase>'
```

## Where the passphrase can be kept

The vault is only as private as its passphrase. AMC can keep it in these places:

- **The environment variable** `AMC_VAULT_PASSPHRASE`, in the shell you export it in. It wins over every store below.
- **A passphrase file** named by `AMC_VAULT_PASSPHRASE_FILE`, the form the container image, the Compose files and the Helm chart set. Every `amc` command reads it through one reader when `AMC_VAULT_PASSPHRASE` is unset: the ordinary commands, `amc up`, `amc studio start`, `amc doctor`, `amc bootstrap` and `amc host bootstrap`. `amc mcp serve` (the server an agent host starts) and the hook forwarder never hold the vault; `amc mcp add`, `amc mcp bring`, `amc mcp review`, `amc mcp on`, `amc mcp remove`, `amc mcp test`, `amc mcp login`, `amc mcp logout` and `amc mcp sign` sign with it like `amc tools sign`. `AMC_VAULT_PASSPHRASE` always wins over the file, so do not set both; `amc bootstrap` and `amc host bootstrap` read the passphrase from the file only and refuse to run when `AMC_VAULT_PASSPHRASE` is also set. The reader accepts two kinds of file:
  - a regular file (not a symlink) that you own, closed to group and others (mode 0600 or 0400); or
  - a mounted secret this user cannot change: Docker and Compose secrets under `/run/secrets` (a read-only bind of the host file, whoever owns it there) and Kubernetes secret volumes (root-owned files reached through the `..data` symlinks, on a read-only mount). The file must not be group- or world-writable, and the user AMC runs as must be unable to change the file or any directory on the way to it, so it cannot replace the file or repoint a link.

  Anything else is refused: a group- or world-writable file, and a file this user could replace (one it owns that others can read, a symlink or file in a directory it can write). An ordinary command then prints one line on stderr and leaves the vault locked; `amc doctor` prints the line and reports the vault locked; `amc up`, `amc studio start` and the bootstrap commands stop with the reason, and `amc up` never replaces a refused file with a remembered, prompted or generated passphrase. A file read by an ordinary command unlocks the vault in that process only: its value never enters the environment, so no child process inherits it, and it is never printed. `amc up` and `amc studio start` pass it to the Studio process they run, as they do `AMC_VAULT_PASSPHRASE`. While the file is set, the remembered store is not read. A process running as root can change every path that is not on a read-only mount, so under root the file must be private to root (0600 or 0400), or the file and every directory on its path must be on read-only mounts (a Kubernetes secret volume is; the `/run/secrets` directory of a Compose secret is not). The shipped image and chart run as uid 10001.
- **The remembered store**: the macOS Keychain item with service `amc-vault`, or the file `$AMC_HOME/vault-credentials.json` (default `~/.config/amc/vault-credentials.json`, mode 0600, plaintext JSON keyed by a hash of the workspace path). The Keychain is used when stdin is a terminal on macOS; the file is used on other platforms, in non-interactive shells, when the Keychain does not answer within 5 seconds, or when `AMC_VAULT_REMEMBER_FILE` names a file. It is written by `amc up` after you answer yes to "Remember this passphrase", by `amc setup` and `amc init --skip-vault` when they generate a passphrase, and by a non-interactive `amc up` outside CI that generates one. This version moved the file under `AMC_HOME`; an entry still in `~/.config/amc/vault-credentials.json` is moved to the new file the first time that workspace's passphrase is read.
- **`.amc/local-vault-passphrase`** (0600, inside the workspace, ignored by `.amc/.gitignore`): bare `amc`, plain `amc up` in your own terminal and `amc monitor start` can write this when creating a vault. Treat this folder as private. Only a process that is not an agent reads it (see below). `amc vault passphrase` removes it, because it holds the old passphrase; bare `amc` then scores unsigned until `AMC_VAULT_PASSPHRASE` is set.
- **Printed lines**: in your own terminal (no agent marker, not CI) with remembering on, `amc init` and `amc init --minimal` remember a passphrase AMC creates and never show it; they say where it is kept (`amc vault passphrase` sets one you know, `amc vault forget` removes the remembered copy). The interactive setup menu offers "Let AMC create and remember one (recommended)" or "Enter my own" and never shows a value. A created passphrase is printed once, with a line saying to save it now, only where nothing keeps it: remembering is off (`AMC_VAULT_REMEMBER=0`, `amc up --no-remember`), the store refused the write, or `amc init --minimal` runs without a terminal, in an agent's shell or in CI, where it prints the export line (under GitHub Actions after `::add-mask::`, so the job log masks it). No other command prints a passphrase.

The trade-off is plain: any process running as the same OS user can read the remembered file, the Keychain item and `.amc/local-vault-passphrase`.

Opt-outs: `amc up --no-remember` (prompt each time), `AMC_VAULT_REMEMBER=0` (no store is read or written; `amc up`, `amc setup` and `amc init --skip-vault` then need `AMC_VAULT_PASSPHRASE`), `amc vault forget` (removes this workspace's entry, from the old path too, and the remembered key of the [key store](#one-key-store-several-workspaces)), and `AMC_VAULT_REMEMBER_FILE=<path>` (forces the file store at that path).

## Who the remembered passphrase unlocks for

A command unlocks the vault from the remembered store only when an interactive operator runs it:

- stdin is a terminal (stdout may be piped, so `amc shell` and `amc ... | jq` keep working);
- the workspace is not in agent mode (`amc mode agent`);
- none of these agent markers is set to a non-empty value: `AMC_LEASE`, `AMC_TOKEN`, `AMC_EVALUATED_AGENT` (set for agents AMC launches), `AMC_STARTED_BY_AI` (set in the commands and hooks AMC runs for an AI), `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT` (Claude Code), `CODEX_SANDBOX`, `CODEX_SANDBOX_NETWORK_DISABLED`, `CODEX_CI`, `CODEX_THREAD_ID`, `CODEX_TOOL_CALL_ID` (Codex), `GEMINI_CLI` (Gemini CLI), `PI_CODING_AGENT` (pi). `AMC_AGENT_ID` is not a marker: the global `--agent` flag sets it for your own commands.

When a marker or agent mode is the reason and stdin is a terminal, the command prints one line naming it (`Vault passphrase remembered in <location> not used: ...`). `amc up` in a shell carrying a marker refuses to read the store and asks you to export `AMC_VAULT_PASSPHRASE` deliberately; a non-interactive `amc up` without a marker (a service manager, a script, a hook or a cron job) still uses the store and hands the passphrase to the Studio it starts. Without a terminal, `amc vault unlock` and every command that unlocks the vault itself refuse with `Vault passphrase needed: export AMC_VAULT_PASSPHRASE for this shell, or re-run this command from your terminal.`

Governance commands (the commands agent mode blocks, plus `user`, `trust`, `firewall`, `policy`, `tools`, `keys`, `identity`, `sso`, `scim`, `studio lan`, `connect hooks install`, `connect hooks remove`, `lease issue`, `gateway`, `ticket issue`, `workorder`, `notary sign`, `pass`) whose vault was opened from the remembered store ask `amc <command> signs with the keys of this folder. Open them with the passphrase saved in <location>?` first, default No. No locks the vault again and holds for the rest of that command, so a command that unlocks itself cannot reopen it. Export `AMC_VAULT_PASSPHRASE` in a shell you control to skip the question. The question is asked on stderr, so it reaches you when stdout is piped and never lands in a command's output. When such a command finds the vault still locked (nothing exported, nothing remembered) and you run it from your own terminal, it asks for the vault passphrase once, masked, on stderr, instead of refusing; an empty answer continues without unlocking. Every other command that has to sign asks in the same way when it needs the keys, and then does its work. `amc run` asks for a passphrase that only you know, because an unsigned result shows no level. Agents and shells without a terminal keep the refusal. Reads under those names that sign nothing (for example `keys list`, `firewall status`, `tools list`, `policy controls`, `policy test`, `connect hooks health`, `user list`, `workorder show`, `pass list`) and `amc down` do not ask. A command that reads the words of your chats, such as `amc verify` or `amc session changes`, opens the folder as `amc chat` does: with the passphrase that this computer keeps, or after it asked you for it once.

`.amc/local-vault-passphrase` follows the same rule without the terminal check (the monitor runs as a daemon): agent mode or a marker means it is not read. Beside an existing vault it is also read only when this machine committed that vault's key set (bare `amc` or the monitor created it here), so a cloned or copied workspace that ships the file never has its vault opened, migrated or committed here implicitly (see [WORKSPACE_TRUST.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/WORKSPACE_TRUST.md)); export `AMC_VAULT_PASSPHRASE` to use such a vault. Bare `amc` then scores unsigned and says why; `amc monitor start` refuses.

The ceiling, said plainly: a coding-agent harness that runs commands in a pseudo-terminal passes the terminal check, so for it the marker list is the only guard, and a harness that sets none of these markers passes both. A process running as your OS user can also start `amc up` without a terminal (above) or read Studio's admin token, which passes OWNER-gated Studio routes ([SECURITY.md](SECURITY.md)). Export `AMC_VAULT_PASSPHRASE` only in shells you control, and use `--no-remember` or `AMC_VAULT_REMEMBER=0` on a machine where agents run as your user.

AMC has no default passphrase. `NODE_ENV=test`, `VITEST` and other test-runner variables never supply one, so a vault is never sealed with a passphrase written in AMC's source. AMC's own test suite sets `AMC_VAULT_PASSPHRASE` in `tests/setup/vaultPassphrase.ts`.

## Payload v2 and purpose keys (P1-08)

The vault holds one key per signing purpose (payload v2). The first unlock after upgrading rewrites a v1 vault as v2 with the same key bytes and keeps the v1 file in AMC home (`<AMC home>/state/keyset-recovery/<workspace scope>/previous-vault.amcvault`), out of the workspace; AMC 1.2.0 cannot read v2, so downgrading is unsupported. Signing call sites take their key per purpose, every key change is an atomic key-set generation, and an unlocked vault without its key set (`.amc/keys/keyset.json`) refuses to sign. See `docs/KEY_LIFECYCLE.md`.

## Rotation

`amc keys rotate --purpose <p>` rotates one purpose's key with a signed rotation statement; `amc vault rotate-keys` remains as the alias that rotates `ledger-row` and `receipt` (the monitor key) and updates public-key history so old artifacts remain verifiable.

Rotation now requires authenticated history. Existing unsigned histories need explicit reviewed migration before historical keys are admitted. See [authenticated key history](KEY_HISTORY.md) for the public format, migration commands, external pin behavior, and rotation recovery files.

### When to rotate

Rotate when `.amc/` was committed or copied somewhere else, when the remembered store or `.amc/local-vault-passphrase` may have been read by something else, when a laptop holding the workspace was lost, or when a person with the OWNER role leaves.

A leaked passphrase together with a copy of the vault file decrypts every key the vault holds, now and after `amc keys rotate`, because rotated keys are sealed under the same passphrase. First change the passphrase with `amc vault passphrase`: it asks for the current passphrase and the new one twice (never on the command line) and re-seals the vault under the new one in one key-set generation that keeps every key (a machine that adopted the key set accepts that generation with `amc keys rotate --accept`, as after a rotation). The same generation re-seals the child vaults a provider-held receipt or artifact-seal key uses. Then it locks the vault, forgets the remembered entry, removes `.amc/local-vault-passphrase` and re-seals every copy of the vault AMC keeps in AMC home (`<AMC home>/state/keyset-recovery/<workspace scope>/`, which `amc keys rotate --restore` uses); a copy that does not open with the current passphrase is left as it is and listed. It waits (up to 5 seconds) for a key rotation, revocation or vault secret write in progress, and refuses, changing nothing, when one changed the vault after the passphrase was checked; a rotation prepared before the change refuses to commit, so neither undoes the other. The old passphrase then opens neither the vault nor AMC's own copies, but a copy made earlier (a backup, a git commit of `.amc`, another machine) still opens with it. So treat a leaked passphrase as leaked keys and also rotate every key with `amc keys rotate --purpose <p> --reason key-compromise`, which needs this machine's pinned trust-list root keys held outside AMC (`--root-key`, see `docs/KEY_LIFECYCLE.md`); the verification chain starts a new epoch.

Then the accounts and tokens: `amc user password <name>` for every console account whose password may be known (it also ends that user's sessions), `amc user revoke <name>` for anyone who left (leases issued for that user stop working at once, and leases that name no one are revoked with `amc lease revoke`; a revoked account cannot be reactivated, so a returning person gets a new username; AMC refuses to revoke or demote the last active OWNER), `amc studio rotate-admin-token` for the one-hour Studio bootstrap credential (clients holding the old token lose access immediately), and for SCIM a new token from `amc scim token create`, replaced in the identity provider ([SCIM.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SCIM.md)).

## What `.amc/.gitignore` keeps out of git

A workspace created by `amc up`, `amc init` or bare `amc` gets `.amc/.gitignore`. It ignores secrets and per-machine runtime state: `local-vault-passphrase`, `license.key`, `studio/` (the admin token, console sessions and Studio state), `studio-demo-host/`, `blobs/unvaulted.key`, `auth/api-keys.json`, `bridge/pairing-codes.json`, `dataflow/token-vault.sqlite*`, `hooks/`, `wire/`, `diagnostics/`, lock directories and SQLite shared-memory files. Signed configuration, `users.yaml` (scrypt hashes only), public keys, the encrypted vault and the evidence stay committable, because the AMC GitHub Action uses a committed `.amc` workspace as it is. AMC never rewrites an existing `.amc/.gitignore`; `amc doctor-fix` writes one where none exists. A secret committed before the file existed stays tracked whatever it says: `amc doctor` reports it (`amc-gitignore`), and the fix is `git rm --cached <file>`, a commit, and rotating that secret as above. AMC writes `users.yaml` and its signature 0600; a checkout from git still yields 0644.

## Console accounts

Console accounts live in the signed `.amc/users.yaml`. Create the first owner with `amc user init --username <owner>` or `amc bootstrap` in a container. Add people with `amc user add`. Use `amc user password <name>` on the Studio host to change a password. You need an unlocked signing vault and a current session for that account or an owner. An owner who linked a phone can type one saved recovery code instead (`--spare-code`, at a terminal only). Replacing all accounts with `user init --force` requires a current owner session. See [Console sign-in and private files](CONSOLE.md) for unattended use.

Password hashing is scrypt at N=2^15 (about 60 ms per sign-in) and stays there until the sign-in path is asynchronous. A password hash made at an older cost is replaced at its next successful sign-in when the process holds the unlocked vault (Studio does), through the signed write; the sign-in's `HUMAN_LOGIN_SUCCESS` audit then carries `reason`: `password-rehashed`, `password-rehash-skipped-vault-locked`, `password-rehash-skipped-user-changed` or `password-rehash-failed` (the old hash stays and keeps working). A sign-in with a current hash carries no reason.

## When unlock refuses

A failed unlock locks the vault: a wrong passphrase, or a vault file that was replaced or corrupted, also closes a session opened earlier, so its keys are no longer used.

Unlock checks that every private key in the vault matches its public key file in `.amc/keys/` (`monitor_ed25519.pub`, `auditor_ed25519.pub`, `lease_ed25519.pub`, `session_ed25519.pub`, and since P1-08 each `<purpose>.pub`). AMC writes the encrypted vault first and the public keys after it, so a write interrupted in between (a crash, a full disk) leaves them disagreeing. Unlock then refuses and names the file, because signatures made with a key whose public half is not the published one would never verify. To recover, stop every AMC process that writes to the workspace, then:

- After a rotation, `.amc/trust.yaml` keeps the retired artifact-seal key's signature. `amc keys revoke` of that key with reason `superseded` or `unspecified` re-signs a trust.yaml that verifies, unchanged, with the current key; a `key-compromise` revocation leaves it refused for review, and one it cannot re-sign is reported with its recovery command. `amc trust resign` (owner mode, unlocked vault) prints the content digest and effective config; `amc trust resign --confirm <that sha256>` re-signs trust.yaml in place, NOTARY settings included, when its content verifies under its recorded signer from key history, even a retired or revoked one; a key-compromise signer also needs `--accept-compromised-signer`, and a signer the operator trust context distrusts is refused. `amc trust init` rewrites trust.yaml to the default LOCAL_VAULT config.
- If a key rotation was interrupted, run `amc keys rotate --resume`: it completes the change or restores the previous key set from `.amc/keys/rotations/gen-<N>/` (`docs/KEY_LIFECYCLE.md`). Recovery directories from rotations before P1-08 (`.amc/keys/rotations/<timestamp>-<fingerprint>/`) are still restored by hand, as [authenticated key history](KEY_HISTORY.md) describes.
- Otherwise restore the vault and the `.amc/keys/` directory together from the same backup. If the vault was created in the interrupted command and nothing was signed with it, you can instead move `.amc/vault.amcvault`, `.amc/vault.amcvault.meta.json` and `.amc/keys/` aside and run `amc init` again.

A vault from before lease and session keys may hold only some of them. Unlock adds the missing keys and keeps the ones the vault has. If a `lease_ed25519.pub` or `session_ed25519.pub` exists for a key the vault does not hold, unlock refuses: AMC cannot check that file, and a new key would replace it. To let AMC create a new key, move that `.pub` file and its `*_history.json` aside; anything signed with the old key will then no longer verify.

## The vault as the default key provider (P2-08)

The vault is the `file` key provider: the default, for development, and the only provider whose keys can leave it (`exportable: true`). With `keys.requireNonExportable: true` in `.amc/amc.config.yaml`, AMC refuses every vault key that no provider key replaces (`KEY_PROVIDER_KEY_REFUSED`). A purpose whose `keys.refs` names a provider key never signs with its vault key, even when the provider is unreachable (`KEY_PROVIDER_HELD`); the one exception is the `ledger-row` delegate, served only under a current provider-signed delegation. A locked vault still reports "Vault locked". See [KEY_PROVIDERS.md](KEY_PROVIDERS.md).

## Saved model keys

A key of an AI company can come in two ways: `amc credentials set OPENAI_API_KEY` reads it at a masked prompt or from standard input, and the local route `POST /api/v1/a4/connections/keys` takes it for the Studio page. For OpenRouter that route can also start a sign-in: you approve a key for AMC on OpenRouter's own page, where AMC asks for a spending limit (10 US dollars) and an end (after 90 days) unless you choose others. All use the same store and the same rules. In the terminal you can also type the company: `amc credentials set openai`. AMC then says which name it takes for the key. AMC first asks the company whether it accepts the key. A key the company refuses is not saved, and an older key stays in use. AMC saves the key and says that it is not tested when it cannot reach the company, when a rule of your organization or this workspace stops the test, when you are in a folder that holds AMC's own files (such as your home folder), and for Together and Fireworks, for which AMC has no test. The key goes to its own company only. A key for another service needs a name of its own, for example `amc credentials set MY_SERVICE_KEY`; it is saved without a test. A key in an environment variable is used first, and AMC does not change it. AMC can also ask your own password program for a key each time and keep none: see [A key from your password program](KEY_PROGRAM.md). It saves nothing under a name that opens a password store, for example `BW_SESSION`.

Supply an operator passphrase through a private `AMC_CREDENTIALS_PASSPHRASE_FILE`. If you use a single workspace, AMC can also use the vault passphrase from `AMC_VAULT_PASSPHRASE` or `AMC_VAULT_PASSPHRASE_FILE`. The dedicated file takes precedence. Keep the unlock material outside the project and the credential directory. When you run AMC from a trusted interactive terminal, it can use the verified workspace unlock for that command. If you did not save the passphrase, the credential commands can ask for it again. Automation needs an explicit source. A missing passphrase stops a new write.

The operator store defaults to `$AMC_HOME/.credentials.yaml`. Its name stays the same for existing clients. Its bytes are a versioned AES-256-GCM envelope. On the first successful `amc vault unlock` with your normal home selected, AMC reads the legacy file, stages an encrypted copy with owner-only permissions, opens it again using the active passphrase source and checks the original has not changed before replacing it. An explicit credential update also writes the encrypted format. Opening `amc guide` or listing references preserves the original file. Use `amc credentials list` to check the references. The operator file can serve several workspaces (below). Keep its original passphrase when rotating a workspace passphrase. Use a separate operator home and passphrase for each tenant.

### One key store, several workspaces

All your workspaces on this computer share one key store. Save a key once, and each of them can use it.

One passphrase opens the store: the one AMC had when it made the store, with your first key. Unless you chose another, that is the vault passphrase of the workspace you were in. When you give that workspace a new one with `amc vault passphrase`, it opens the store from then on, and the old one no longer does. Start AMC again where it runs. When you use your keys there, AMC remembers the key that opens the store. Your other workspaces open the store with it.

- **When AMC remembers it:** only if the vault passphrase of that first workspace is in the remembered store or in `.amc/local-vault-passphrase`.
- **Where it stands:** in the macOS Keychain (service `amc-key-store`), or in `vault-credentials.json` with the remembered passphrases. It opens the key store and no vault.
- **Who can use it:** you in your own terminal, and the AMC that you start with `amc up`. In a workspace that AMC set up by itself, also `amc ask` and an editor without a terminal. The rules and their limits are those of a [remembered passphrase](#who-the-remembered-passphrase-unlocks-for).
- **What it means for you:** a program that runs as your user can read it, as it can read a remembered passphrase. Whoever has it and the key store can read your keys.
- **How to remove it:** `amc vault forget`. It comes back when you use your keys in the first workspace again. With `AMC_VAULT_REMEMBER=0` AMC neither keeps it nor uses it.

A workspace can still say: "This workspace cannot open the keys saved on this computer." Then AMC does not have that key yet, or you removed it. Do this:

1. Open AMC in the workspace where you saved your first key, and type `amc credentials list` there.
2. Start AMC again in the other workspace.

Until then you can still chat there. Use the stand-in model, a model server on this computer, or a key from an environment variable.

If the keys stay closed, AMC did not keep the passphrase of the first workspace: you type it each time, or a variable holds it. Give the key store a passphrase of its own then:

1. Stop AMC in every workspace: `amc down`
2. Make a file with a new passphrase that only you can read. Keep it outside your projects and outside the folder of the key store: `(umask 077 && openssl rand -base64 32 > ~/amc-keys-passphrase)`
3. Put the old key store aside: `mv ~/.config/amc/.credentials.yaml ~/.config/amc/.credentials.yaml.old` (with `AMC_HOME` set, the file is in that folder).
4. Name the file to every AMC command: add the line `export AMC_CREDENTIALS_PASSPHRASE_FILE="$HOME/amc-keys-passphrase"` to the start file of your terminal (`~/.zshrc` on a Mac, usually `~/.bashrc` on Linux) and open a new terminal window.
5. Start AMC as always and save your keys again. Every workspace that you start from such a window can use them.

The Mac app does not read the setting of step 4, so it cannot open a key store made this way.

If you know the old passphrase, write it into the file in step 2 and leave out step 3 and the saving in step 5. Keep the file: without it nobody can open the key store, and you would have to save your keys again. Anyone who can read both files can read your keys.

Before first unlock an existing legacy file can still be read. Earlier copies and backups can contain plaintext. External environment variables and user-managed `.env` files remain separate and may contain plaintext. Private prompts, grant files and backups need their own access controls.

## Give one agent access to private search

Use a dedicated search token. Review the service and the exact workspace before you grant access. This option is for a protected SearXNG endpoint that accepts a bearer at `GET /search`. If you do not need private search, leave this unset.

1. From the trusted workspace, run `amc credentials bind-search OFFICE_SEARCH --agent default --origin https://search.example.org`. Enter the token at the prompt. Substitute your service's HTTPS origin. AMC also accepts a literal loopback origin for a local test.
2. Add the following entry to `tools.allowedTools` in `.amc/tools.yaml` or edit the existing `web_search` entry. Review every grant in the file. Run `amc tools sign` and `amc tools verify`.

```yaml
- name: web_search
  actionClass: NETWORK_EXTERNAL
  allow:
    hostAllowlist:
      - search.example.org
    searchCredential: OFFICE_SEARCH
```

The bare name grants the default HTTPS origin. If a test requires a nonstandard port, include both the exact origin and its bare hostname in the allowed hosts list. See `docs/NATIVE_TOOLS.md` in the source checkout for the network rules. The credential remains bound to one exact origin.

3. Check the agent budget, firewall and signed action policy. A missing firewall policy blocks the request. Check `amc firewall status` and `amc governor check --agent default --action NETWORK_EXTERNAL --risk med --mode execute`. A call of the kind `NETWORK_EXTERNAL` stays a simulation in a new workspace, also after a yes, until its execution requirements are met. The grant alone cannot satisfy a required ticket or approval. A signed `executeOnApproval` rule can let a reviewer approve an exact call when maturity evidence is missing. Other restrictions continue to apply.
4. Select `--tools workspace --web-search-searxng https://search.example.org` on a native run. The model supplies the query. The transport supplies the bearer only for the bound destination and agent. A `TOOL_SECRET_USE` audit row links the release decision to its authorization ID and digest before the network request. The transport rechecks the grant and live controls for each request. It cannot prove the service received it. AMC refuses redirects and direct echoes of the token. Use a service you trust with both queries and the token.
5. To stop future releases, run `amc credentials bind-search OFFICE_SEARCH --agent default --origin https://search.example.org --revoke`. Also revoke the token at the service if necessary. Existing evidence stays intact.

## Saved ChatGPT sign-ins

Choosing **Keep me signed in on this computer** lets Studio save a renewal token in the encrypted operator credential file. Each workspace and local person has a separate entry under `AMC_CHATGPT_SIGN_IN_` with a hashed suffix. The entry also holds the client ID, account hash and renewal time. AMC rotates it under the file lock. Ordinary credential lookups cannot select it. Regulated workspaces use temporary sign-ins.

**Disconnect** removes the entry from the live store. A backup may still contain an earlier copy. If revocation fails, disconnect AMC in ChatGPT settings. A program running as the same computer user with the passphrase can open the store. The temporary access token can be read by a program with access to the running chat’s environment.
