# Workspace trust on first use

A workspace signs its own `.amc` (the tools policy, agent presets, the Action
Policy) with its own key set, and a repository can ship both. Cloning such a
repository and running a native agent session would apply its signed
`tools.yaml` (shell write grants, egress hosts, read-deny, binaries) and its
signed presets with your rights. Workspace trust is the consent step in front
of that, comparable to Claude Code's workspace trust dialog and Gemini CLI's
trusted folders.

## What is checked, and where

Every native session entry checks the workspace before it loads anything the
workspace signed: `amc agent-loop run` (and every turn of `agent-loop chat`),
`amc native-schedule run-due|watch`, and `openAgentSession`, which the SDK, ACP,
Studio native tasks, the wire consumer and the trial runner all use. Delegated
children run inside their parent's session and inherit its verdict. Every entry
checks before the vault is unlocked, so a refused run never migrates a 1.x
vault (a migration commits a key set on this machine and would then count as
your own work); only an explicit vault command in that workspace does that.

The verdict (`src/security/workspaceTrust.ts`) builds on the key-set anchoring
that already exists in `src/keys/keyset.ts`:

| Workspace | Verdict |
|---|---|
| Its key set was committed on this machine (`amc init` or a key rotation ran here) | trusted, no record needed: it is your own |
| It has no signer: no key set and no legacy role key (`.amc/keys/auditor_ed25519.pub`) | trusted: nothing signed in it can verify; the session is pinned to "no policy", so keys and a tools policy that appear while it is open are refused, not applied |
| A 1.x key layout (role keys, no `keyset.json`) whose signed `tools.yaml` verifies with the legacy auditor key | first use: consent binds that key's fingerprint (recorded as generation 0) |
| Otherwise, no consent record on this machine | first use: refused until you trust it |
| A consent record, same signer and same signed `tools.yaml` | trusted; the consented `tools.yaml` digest is pinned for the session (a re-signed policy under a long-lived session is refused, not applied). Consent given while no signed `tools.yaml` verified pins "no policy" the same way: a policy signed later is refused for the rest of the session |
| A consent record, but the signer, the signed `tools.yaml` or the signed presets (`.amc/agents.yaml`) changed | changed: refused until you trust it again |
| The consent store is unreadable | refused for every workspace, with the repair step named |

The refusal names what the workspace would apply: the key-set generation and
digest, how many signed tools, how many shell write grants, egress hosts and
binaries, and how many signed presets. Presets are bound because they choose a
run's approval gate and delegate provider: a preset re-signed after consent (a
dropped `approveTools`, a foreign `delegate.provider`) is a changed surface.
`agent-loop run` checks trust before it reads a preset. A later key-set fork or
rollback is still refused by the key-set anchoring itself (`FORK_DETECTED`,
`ROLLBACK_DETECTED`).

The signed file `.amc/ais.yaml`, which can send questions for an AI company to another address, follows the same verdict.
In a folder that is not trusted AMC asks no AI at all, before it looks for a key, and names the hosts in that file. The
question about trust lists them. See [STUDIO.md](STUDIO.md).

## Giving consent

Consent comes only from the operator, never from a file in the workspace:

- `amc trust workspace` records it (`--status` shows the verdict, `--revoke`
  removes it, `--repair-store` moves an unreadable store aside, `--json`).
  It then says what counts now, and what still waits for a yes of its own,
  each with its command. In a folder without AMC it sets the folder up first,
  as `amc chat` does;
- `/trust` in a terminal chat shows what would count, asks, and records the
  same. The next answer of that chat reads the instructions of the folder;
- `--trust-workspace` on `agent-loop run`, `agent-loop chat`, `amc acp` and
  `native-schedule run-due|watch`; `trustWorkspace: true` in the SDK client
  options (the SDK spawns `amc acp --trust-workspace`, so the record says
  `acp-flag`; an in-process `openAgentSession({ trustWorkspace: true })` says
  `sdk-option`);
- `AMC_TRUST_WORKSPACE=1` for a headless host (Studio, the wire consumer, CI).
  Studio forwards it to its native-task child, which records the consent in the
  credentials home Studio runs with (`AMC_HOME` for that child), so `amc trust
  workspace` must also use that home when run by hand.

The record lives in `<AMC home>/state/workspace-trust.json` (0600, written
atomically under the control-file lock), keyed by a digest of the workspace's
real path, and holds the key-set generation and digest, the signed `tools.yaml`
digest, the signed presets digest, the time and the source of consent.
`AMC_HOME` moves it with the rest of the AMC home.

## A folder's own files

A trust record on this machine is also what lets a folder's own files load: its instruction files, skills, hooks,
project MCP servers and its project `.env`. A folder `amc init` set up here before HP-19 counts too (its key set was
committed here and its signed `amc.config.yaml` verifies). A folder is judged by its real path, so naming it through a
symlink changes nothing.

Programs and environment values that the folder names in its own `.amc/amc.config.yaml` need one thing more: the file must
be signed as it stands (`amc verify --sign-config`). Otherwise AMC starts its own programs and says why. See
[RUNTIMES.md](RUNTIMES.md).

A `.env` in a folder this machine has not trusted is no longer read into credential lookup, so a key kept there is not
used and lookup falls through to your user `.env`. In a folder that has an AMC workspace (`amc init`, by a person or
headless), when `amc agent-loop run` then refuses with `MISSING_CREDENTIAL` and when the first-use guide (which
`amc agent-loop chat` shows) finds the reference unset, and in any folder when `amc credentials describe` (text or
`--json`, as a `note` field) finds the reference unset or set only in the user `.env`, AMC says that a `.env` exists in
this folder, that it was not read because nobody has trusted the folder on this machine, and that a person runs
`amc trust workspace` to trust it. In a folder that was never initialised, `amc agent-loop run` prints the generic
missing-credential message and the line saying which of the folder's files were not loaded, the `.env` file among
them; it does not say that a `.env` exists there. A folder must be initialised (`amc init`) before a run can complete
in it, with or without a `.env`. The `MISSING_CREDENTIAL` refusals from
`amc acp` (and so the SDK) and from schedules do not name the skipped file yet. The prompt `amc init` shows in a folder with
files of its own lists the `.env` among what trust would load.

The check reads the trust store in `AMC_HOME` even when `--credentials-home` points elsewhere, and an unreadable store
means the `.env` is not read. It runs each time the credential store reads its files: at start, on a write, on an
explicit reload, and in `amc acp` at the start of every session, so in a folder that has its signing keys
`--trust-workspace` on the first run or session already reads the `.env`. Like the loaders of the folder's other files,
this check records the consent when the host set `AMC_TRUST_WORKSPACE=1` and the folder has its signing keys, so
`amc credentials describe` and every other command that reads the `.env` can record it too (an agent's process never
does). A folder with no signing key cannot be
trusted (`amc trust workspace` refuses it), so its `.env` is not read; the missing-credential message (in a folder never
initialised, the folder line beside it) still names `amc trust workspace` in that case. The trust record itself is not watched: a long-running process that watches the credentials file
picks up trust granted later only at its next reload, not when the trust record changes. The same holds for trust
that is revoked: such a process keeps the values it read from the `.env` until its next reload.

## On the page

At this computer, Home and Chat show a note while the open folder brings things that nobody trusted yet: "This folder
brings 1 instruction file, 2 skills and 1 program that starts by itself." The note counts instruction files, skills,
commands, programs in `.amc/hooks.json`, kinds of helper, tool programs and a `.env` file. It shows names and never the text of a file.

- **Trust it** shows each name and what it does, then asks an owner for the password. The yes counts for exactly the
  list that was shown: when a name, or the text of an instruction file, a skill, the hooks file, a kind of helper or a server file changed
  in the meantime, AMC asks to look again. Afterwards the yes covers later changes too, as `amc trust workspace` does. The next answer reads the
  instructions of the folder, also in a chat that is open. The rest counts in new chats. The folder's own skills and commands
  (`.amc`, `.agents`) then work without another yes, also ones that come later. Skills from other programs, and skills that
  come or change while a chat is open, wait for a review ([NATIVE_SKILLS.md](NATIVE_SKILLS.md)). Programs in `.amc/hooks.json`
  wait too: until a person accepted them (`amc native-extension hooks inspect` shows them and the next command), a chat in a
  trusted folder refuses each message and says why.
- **Look only** leaves these things out and closes the note in this browser until the folder brings something else. It
  does not close the folder: an AI in a folder chat reads its files under the rules of the folder as before.
- When the folder's signed rules or keys are new to this computer, or changed since the yes, no chat starts there. The
  note says so and has no Look only.

**Settings, This computer, Folders** (`/console/folders`) lists the folders that this computer trusts, for an owner. "Stop
trusting it" asks for the password, removes the record and keeps the folder out also when AMC was set up in it. No file
changes. What an open chat has read stays in that chat. A folder that is gone can leave the list the same way.

Each decision has a signed row: `FOLDER_TRUSTED`, `FOLDER_TRUST_ENDED`, and `FOLDER_TRUST_NOT_CHANGED` when the list could not
be written. The row names the person, a digest of what was shown and a digest of the folder's place, and no path. A
program that an AI started, a request from another computer and a person who is no owner are refused. A list that AMC
cannot read is never written over: `amc trust workspace --repair-store` moves it aside. While AMC runs with
`AMC_TRUST_WORKSPACE=1`, the page cannot end the trust in its own folder, because the next chat would write it again.

**The key for your records.** One key signs every record of a folder. Schedules, scores and other verified results wait
until a person confirms that key on this computer. **Confirm the key** stands on those pages and under **Folders**. The
box shows the fingerprint of the key before it asks an owner for the password. Keep a copy of the fingerprint outside the
folder. AMC then checks the whole record with this key, as `amc trust pin-monitor` does, and accepts it on this computer
for a year. The first time, AMC also makes a file that renews this and shows where it is. Copy it to a safe place away
from the computer. The signed rows are `MONITOR_KEY_CONFIRMED_BY_OWNER`, and `MONITOR_KEY_NOT_CONFIRMED` when the check did
not finish. The page never confirms a key that ran out, was taken back or changed while the box was open. It also refuses
while the folder itself waits for a decision, from another computer, and when an AI's program runs AMC. In all these
cases use `amc trust pin-monitor --status` in a terminal first.

## A floor above the workspace

Consent decides whether this machine applies a workspace's own signed settings. It cannot stop someone who makes a
new folder from signing permissive settings there. An administrator who needs limits no workspace can loosen installs
an organisation floor in a root-owned system folder ([MANAGED_POLICY.md](MANAGED_POLICY.md)). With
`folderTrust.requirePersonConsent` in that floor, keys made on this machine no longer trust a folder by themselves,
`AMC_TRUST_WORKSPACE=1` does not count as consent, and a process that carries an AI-agent marker (or a workspace in
agent mode) cannot record consent, through `amc trust workspace` or any other entry.

## Limits

- A workspace that migrated from 1.x on this machine (an explicit vault
  command unlocked it here) holds a key set this machine committed and reads as
  your own; that migration is the operator's action in the workspace. Nothing a
  repository ships unlocks it implicitly: `.amc/local-vault-passphrase` is read
  beside a vault only when this machine committed that vault's key set, so bare
  `amc`, `amc run`, `amc init` and `amc monitor start` never open, migrate or
  commit a cloned vault with a passphrase the clone supplies.
- Consent binds the signer, the signed `tools.yaml` and the signed presets.
  Skills are not part of the digest (they are prompt text, stamped as data).
  Neither are the Action Policy and budgets: they can only narrow what the
  consented tools policy grants, so a repository that relaxes them after consent
  cannot exceed that policy, though calls they had narrowed (to `SIMULATE`, or
  under a budget) can then run.
- A session never asks for consent by itself, by design: a TTY run is refused with the
  message above, and the operator re-runs with the flag or `amc trust workspace`.
  A prompt that any terminal can answer would give an agent driving a terminal on
  this machine a way to consent; the explicit forms leave a command in the
  operator's own history. `amc` alone, `amc bring`, the setup commands and `/trust`
  ask a person at a terminal. They first show what the folder brings, and no is the usual answer.
- The question, and a no to it, adopt none of the folder's keys on this machine.
  The consent does, and AMC says so when the command ends.
- The verdict of a check, and a yes from the terminal, are not written to the evidence ledger; the consent record is
  machine-local state in the AMC home, like the anti-rollback marks.
- An existing workspace whose keys were created before anti-rollback marks
  existed on this machine reads as adopted, not committed, and is asked once.

**Going to another folder.** The same page, also in the menu of the person under "Folders", says for each folder whether its
own AMC runs. If it runs, "Open it" leads there; AMC checks first that this program holds the keys of that folder. If it does
not run, "Start AMC there" starts it, for an owner at this computer, with the password. AMC opens the vault of that folder
only with the password that this computer remembers, and first signs a row `FOLDER_AMC_STARTED` here, which says that an owner asked for it. The page does not handle
the vault password of another folder, so without a remembered one it says so and shows the line for a terminal. In the Mac
app there is no such button: choose File, then Open Folder. In a terminal, `amc folders` lists the same folders with a number, and `amc folders open 2` starts AMC in the second one. Each
folder keeps its own records, people and rules. A browser keeps one sign-in for all folders of one computer: signing in at
the second folder ends the sign-in at the first.
