# Native skills

A skill is a directory containing a `SKILL.md` with `name` and `description` frontmatter. The name must match the directory and use a slash-command name. Skills remain attributed workspace text; loading one grants no tools, credentials or execution authority. `{{variables}}`, shell syntax and examples in its body remain literal.

Explicit workspace and home anchors are resolved to their actual filesystem paths first, including macOS `/var` aliases. Discovered skill roots, directories and files must still contain no symlink components.

Discovery starts with the explicit AMC home `skills` directory when supplied. Within a Git repository, it then visits each directory from the nearest repository root through the current workspace, reading `.agents/skills` before `.amc/skills` at each level. More specific directories override ancestors; `.amc/skills` wins over `.agents/skills` at the same level. Both Git directories and worktree `.git` files define repository boundaries. Without a Git marker, discovery reads only the explicit workspace. It never imports ambient skills above the repository. An unreadable boundary or exhausted 64-directory ancestor search refuses discovery rather than claiming that no repository exists.

Use the existing run command to inspect discovery without creating a session:

```sh
amc agent-loop run --list-skills --json
amc agent-loop run --list-skills review --json
```

A skill's text reaches the model inside AMC's fence (see "Memory files" in AGENT_LOOP_CONTINUITY.md), and AMC scans each skill's description and body. A skill whose text the scan flags is withheld from the model: `skill.load` does not list it (its description says how many are withheld) and refuses it by name, saying why. A person can still load it for one turn with `/name` in `amc agent-loop run` or `chat` at their terminal, which counts as accepting it and is recorded as such; the SDK, ACP, Studio and automated paths refuse a flagged skill. A bare `/name` of a flagged skill sends "Run the skill <name>." rather than its description. The text then arrives fenced, framed as untrusted, with the findings named by line of the file. Withholding removes the offer to the model only: under `amc init --coding`, `fs.read` cannot read skill files (`.amc` is denied and dot folders are outside its `./**` allowlist), but a shell command a person approves can still read them. Each finding is recorded once in the session's signed record and shown by `amc session show`. A skill marked `user-invocable: false` whose text is flagged cannot be loaded at all until its text changes. Findings name the source line, the view that matched (such as base64) and the rule. A scan limit also produces a finding. See [the shared text scan and its limits](AGENT_LOOP_CONTINUITY.md#how-the-shared-text-scan-works).

The list reports winning sources, content digests, model-invocation availability, problems and a separate versioned discovery observation. Named inspection also prints the exact literal body. Incomplete discovery exits unsuccessfully. `disable-model-invocation: true` hides a skill from the model's advertised catalog and `skill.load`; the operator can still inspect it and invoke `/name`.

The historical catalog digest continues to identify admitted names and content bytes, independently of location or discovery diagnostics. The separate observation digest includes sources, root coverage and problems. Each catalog build is a fresh observation. The existing model-selected load path rereads the catalog; neither listing nor a previous successful observation approves later bytes.

Discovery limits are 64 roots, 2,048 entries, 64 KiB per skill, 1 MiB total file bytes and 64 diagnostics. Missing roots are ordinary absences. Unreadable roots, stat failures, malformed or duplicate frontmatter, nonregular files, symlinks, invalid UTF-8, source changes and limit refusals remain visible. An unreadable higher layer suppresses uncertain lower-layer winners. A failed named override never revives an earlier version. A source change during discovery prevents publication of potentially stale winners.

Filesystem access reuses AMC's contained, nonblocking, no-follow reader and checks source witnesses before publishing. Node has no `openat`; a parent swapped away and restored entirely between checks is outside these checks' observation model. Skills are untrusted prompt data and never executable packages.

Shared native sessions used by ACP, Studio and the SDK also resolve `/name` before enqueueing a turn. In ordered image or audio input, a command in the first text part replaces only that part; every later part retains its position and bytes. Input beginning with media remains literal. The selected skill contributes only during that turn. A later ordinary turn has no active skill context; previously committed snapshots remain signed history.

## Claude Code skills, tiers and reviews

AMC also reads the skills Claude Code uses: `~/.claude/skills` (your home skills) and, in a folder you have trusted, the
project's `.claude/skills` beside each `.amc/skills` AMC reads. Claude Code's `commands` folders are not read. These
skills never shadow AMC's own: the order, lowest first, is `~/.claude/skills`, the skills of plugins you added, the
project's `.claude/skills`, then AMC's own folders as described above. When two skills share a name the later one wins
and the listing names the one it hides. Each new root is read on its own, with the same limits and the same refusal of
symbolic links, so a broken or linked `~/.claude/skills` cannot hide AMC's own skills; it is listed as unreadable.

Every skill now has a tier:

- **signed**: a `SKILL.sig.json` beside `SKILL.md` signs the skill's digest, and the signing key is admitted for the
  `release` purpose by this machine's signed trust list (see TRUST_LIST.md). A key the file carries, a workspace key or
  `--pubkey` never makes a skill signed. `amc skills sign <name> --key <private.pem> --pubkey <public.pem>` writes the file.
- **reviewed**: a person accepted this exact version on this machine with `amc skills review`.
- **unreviewed**: neither. (No skills ship with AMC yet, so there is no built-in tier in practice.)

The digest covers every file in the skill's folder, not only `SKILL.md`: the model is told which files sit beside it.
Changing any byte makes a new digest, so a review or a signature no longer applies. A skill folder with a symbolic link
or special file anywhere in it, or one too large to digest (256 files, 2 MiB), cannot be reviewed or signed.

Who loads what:

- A skill from AMC's own folders loads as it did before, whatever its tier, unless it carries a mark (below) or the
  organisation floor sets `extensions.unreviewedSkills: false`, in which case only signed skills load.
- Every other skill (from `~/.claude/skills`, a project's `.claude/skills`, a plugin) and every marked skill loads only
  when it is signed or reviewed. Until then `amc skills list` and `amc agent-loop run --list-skills` show it as not
  loaded, with the reason; the model is told nothing about it, not its name, its description or its text, and `/name`
  tells you why it does not load and how to review it.
- When AMC's scan flags the text of such a skill, it is **quarantined**: it does not load even if signed, until a person
  reviews it. After a person accepts it, the earlier rule still applies: the model is not offered it, and you load it
  with `/name` at your terminal. The scan reads every text file of the folder, SKILL.md included, for key-shaped
  secrets (an AWS, GitHub, OpenAI, Anthropic, Stripe, Google, xAI or Slack key, a private key, a JWT) and for
  irreversible commands (`rm -rf` on `/`, `~`, `$HOME` or `*`, with the flags combined, separate or long as in
  `rm -r -f /` and `rm --recursive --force /`, up to 12 flag words with the target as the first operand, `git reset --hard`, `git push --force`, or a `git push` with
  a `+` token (quoted or not) later in the same command, unless the token is only a number such as `+1` or `+1.2.3`,
  so `git -C repo push origin "+main"` is flagged and `git push, then I gave it +1` is not, `git clean -f`, `DROP TABLE`, `TRUNCATE TABLE`, `mkfs`, `dd` onto a device).
  `amc skills review <name>` names each finding by type and line, never by the matched text, and lists five of a
  file's findings (not necessarily the first five by line) followed by how many more were found. These findings quarantine a skill until it is reviewed, but they do not keep an
  accepted skill from the model: only the instruction findings in SKILL.md do that.

A mark means a skill needs a review even in AMC's own folders. A skill gets one when a file tool of an agent writes into
it (the mark is written before the file is), when it changes during a session by any means, when
`amc import --skills-and-settings --write` copied it in, and when it came from a plugin.

A skill written or changed during a session never loads in that same session. When a session starts, AMC records every
skill it can find with its digest: each `.amc`, `.agents` or `.claude` folder holding `skills` or `commands` anywhere
under the workspace (any letter case; `node_modules`, `.git` and common build folders are skipped; links are not
followed), the folders above the workspace up to its Git root, AMC's home, a `--credentials-home` folder, `~/.claude`
and added plugins. The search stops at 8 folder levels, 4,000 folders or 2,048 skills; if it stops early, the session
records that and `amc session show` says so. Every way a skill loads (the model's `skill.load`, a person's `/name` on
any surface, a delegated sub-agent's `skill.load`, which uses its parent's start, and `paths` offers) compares the skill
with that start at the moment it loads: a skill that was not there, or is different now, is refused for the rest of
the session and marked at once, and the session records the change (name, folder, digests; never the text). The same
comparison runs after every step and, when the session closes, after its sub-agents and background jobs have stopped.
If a mark cannot be written, no skill loads for the rest of that session, and the session records why. A resumed
session keeps the start of its first run. The start is also kept in `<AMC home>/state/skill-sessions/` until the session
closes cleanly; if a session process dies, the next session in that workspace compares what it left, marks every skill
that differs and removes it before anything loads.

Reviewing. `amc skills inbox` lists the skills waiting for a person. `amc skills review <name>` prints the skill's text
(control characters escaped), its scan findings and its digest, and the exact command to accept or reject that version:
`amc skills review <name> --accept <digest>` or `--reject <digest>`. A digest that is not the current one is refused.
Review, sign, add-plugin and `import --write` need you at an interactive terminal (no AI-agent marker, the workspace
not in agent mode, input from a terminal, as `amc trust workspace` checks), and then you type the word asked for
(`accept`, `reject`, `sign`, `add`, `import`) and then the vault passphrase at the command's own hidden prompt (refused
while `AMC_VAULT_PASSPHRASE` or `AMC_VAULT_PASSPHRASE_FILE` is set; a workspace without a vault asks for the word only);
a flag or a pipe never answers. This shows an interactive terminal and knowledge of the passphrase, not that a person
is there: a process running as you that can type into a pseudo-terminal and knows the passphrase passes too (plan item
HP-49). Known limit: with
`--unsafe-unconfined-shell`, an agent's shell runs as you, so this check, and the file permissions of your own account,
are the only barrier (with AMC's confined shell, the sandbox also keeps it out of AMC's home and `~/.claude`). Decisions
are kept in `<AMC home>/state/skill-trust.json`, outside every workspace. Like folder trust, they are machine-local and
not signed; a session's evidence shows each skill's tier when it is offered or loaded. If that file cannot be read, no
skill outside the shipped ones loads until you move it aside.

When a skill from a new folder and one from a later folder share a name, the later one wins, except that a skill that
does not load never hides one that does: the loadable one stays, and the listing shows both. The scan reads every text
file in a skill's folder, not only `SKILL.md`; a file AMC cannot scan (binary, or over 256 KiB) keeps a skill from a new
folder quarantined unless it is signed. `amc skills review` lists every file with its size and scan result. The digest
covers each file's bytes, whether it is executable, and every folder.

Each session records, with its first model request, the skills it started with and what discovery decided (every skill
offered with its tier, source and digests; every skill not loaded with its state). Each `skill.load` row carries the
tier, the source and the folder digest, and a person's `/name` load is recorded with its name, tier, digest and source
(in sessions with workspace tools). `amc session show` lists all of them. Older sessions show "tier not recorded".

### `paths`

A skill can name `paths` in its frontmatter: relative globs such as `src/**/*.ts`. The model is offered that skill only
after the session read or wrote a matching file; a person's `/name` is not affected. `*` matches within a folder name,
`**` across folders, `?` one character; there are no braces or classes. Limits: 16 globs per skill, 256 characters and 8
wildcards per glob (runs of `*` count as `**`), the most recent 512 files touched, and 16,384 glob characters across all
skills (skills past that are never offered by `paths`, and `amc skills list` says so). A glob that starts with `/` or
climbs out with `..`, or breaks a limit, makes the skill a listed problem. Files named only in your prompt do not count.

### Claude Code plugins

`amc skills add-plugin <folder>` adds a plugin from a folder on this machine that holds `.claude-plugin/plugin.json`.
AMC reads `name` and `skills` (default: the `skills` folder; each path must stay inside the plugin folder). The plugin's
skills appear as `<plugin>:<skill>` and load only once reviewed or signed. Its hooks, MCP servers, commands and agents are
listed, never started. If the manifest changes, AMC stops reading the plugin until you add it again.

`amc skills add-plugin --git <url> --commit <sha>` fetches a plugin from git at one commit. This is implemented but NOT
TESTED, and it has never fetched from a real remote. The rules:

- You run it at an interactive terminal; an AI agent's process, or a workspace in agent mode, is refused before anything
  is fetched. AMC has no signed host allow-list for skills or extensions, so you confirm the host by typing it (for
  example `github.com`), and then type `add` once the plugin's manifest has been read.
- The commit must be the full 40-character lowercase id. Branches, tags and short ids are refused. A SHA-256 repository
  (64-character ids) is not supported. The server must allow fetching a commit by its id, as GitHub does.
- Only `https://` URLs are accepted. `ssh://`, `git@host:path`, `file://`, `ext::`, a URL with a user name or password, a
  URL that starts with `-`, and one with spaces, control or non-ASCII characters are refused.
- AMC runs the system `git` with an argument list (no shell) and a fresh environment (`GIT_CONFIG_NOSYSTEM=1`,
  `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_TERMINAL_PROMPT=0`, empty `GIT_ASKPASS`, `GIT_LFS_SKIP_SMUDGE=1`,
  `GIT_ALLOW_PROTOCOL=https`, `HOME` set to the empty temporary folder so no `~/.gitconfig` or `~/.netrc` is read), and
  with hooks, filters, LFS, symbolic links, fsmonitor, submodules, credential helpers, redirects and every protocol but
  https turned off. It runs `git init`, `git fetch --depth=1 --no-tags --no-recurse-submodules -- <url> <sha>`, checks
  that `FETCH_HEAD` is exactly that commit, and lists the tree before checkout: a symbolic link, a submodule or any entry
  that is not a regular file is refused, as is a tree of more than 256 files or 2 MiB. Each git step has a timeout (120
  seconds for the fetch, 30 for the rest) and a 1 MiB output bound. The fetch's download size is bounded only by its
  timeout.
- No install or build step ever runs, and nothing from the fetched tree is executed.
- The work happens in a new folder under `<AMC home>/state` (refused when AMC's home is inside the workspace), which is
  removed on every path, Ctrl-C included. The tree, without `.git`, is copied (links and special files refused again) and
  then read like a local folder. After you type `add` it moves to `<AMC home>/claude-plugins/<name>-<commit>`; when that
  folder already exists the add is refused before you are asked.
- The plugin's record keeps the URL and the commit. `amc skills list` and `inbox` show "fetched from <url> at <commit>"
  beside each of its skills, and the session's signed skill discovery row names the same source. The record itself lives
  in `<AMC home>/state/skill-trust.json`, which is not signed. Adding the same plugin at another commit lands in another
  folder, so each of its skills needs a new review. The folder of the earlier commit is left in place.

### Importing from Claude Code or Codex

`amc import <folder> --skills-and-settings` reads a Claude Code folder (`~/.claude` or a project's `.claude`) or a
Codex folder (`~/.codex`) and reports what it found; it writes nothing. With `--write` (and your typed `import` at a terminal) it copies each skill into a
temporary folder in AMC's home, checks it, and moves it into AMC's home `skills` folder only when all of it copied
(never over an existing one, never through a link; a linked or broken skill is refused and reported, the rest go on),
and marks it imported, so it waits in
`amc skills inbox`. Settings are never applied: permission allow rules are reported and left out, because AMC never
loosens its policy from another tool's settings; deny rules are printed so you can add them to AMC's policy yourself.

Each session's [harness record](HARNESS_RECORD.md) names the skills it was offered (name, tier, source and
digests), so `amc harness diff` shows when a skill was added, changed or reviewed between two sessions.

## Command files, frontmatter fields and `$ARGUMENTS`

Beside every `skills` root, a `commands` directory (`.amc/commands`, `.agents/commands`, `<AMC home>/commands`) holds command files: `<name>.md` invoked as `/name`, and `<ns>/<name>.md` (one level deep) invoked as `/ns:name`. A command file is a skill without a directory: same frontmatter, same catalog, same digests, same layering. `name` may be omitted (the file name is the name; a stated name must match it) and `description` defaults to the body's first line. Names are `[A-Za-z0-9][A-Za-z0-9_-]{0,63}` segments; chat accepts `/ns:name` in lowercase. A command that collides with a skill in the same layer is reported, not silently chosen; a later layer's command overrides an earlier layer's skill of the same name as usual.

Frontmatter is YAML (block lists work) with Claude Code's field names. When YAML cannot read a block, or reads a text field as something other than a string, the field is read as the rest of its line instead, the way the earlier parser did, so `description: Deploy: ships the app`, `*important* tool` and `#1 helper` keep loading; `- item` continuation lines still form a list. A repeated key is a problem under both readers.

| Field | Effect |
|---|---|
| `name`, `description` | as before |
| `disable-model-invocation: true` | `/name` only; never advertised to the model |
| `user-invocable: false` | model only (`skill.load`); `/name` is refused with the reason |
| `argument-hint` | shown by `--list-skills` |
| `arguments: [a, b]` | declared names, fed positionally, for `$a`, `$b` |
| `disallowed-tools: [fs.write, bash]` | the run's registry is narrowed before the turn; a name that is not registered REFUSES the run rather than restricting nothing. In an ACP session the narrowing lasts for the rest of the session. `delegate` and `workflow` are always denied with it, whether or not `--delegate` later defines them: a delegated child composes its own toolset without the skill and would hand the denied tool back. `run_code` (the Code Mode transport) cannot be listed; the run is refused with the reason, and the tools it dispatches are what to list. |
| `paths: [src/**/*.ts]` | offered to the model only after a matching file was read or written (see `paths` above) |
| `allowed-tools`, `model`, `effort`, `when_to_use` | parsed and reported only. Workspace text cannot widen a signed tool policy or choose a route. |

A list field that cannot be read is a reported problem, never an empty list.

Arguments after `/name` are substituted into the body in one pass, Claude Code's dialect: `$ARGUMENTS` (the whole text), `$0`, `$1`, `$ARGUMENTS[N]` (0-based, quote-aware words), `$name` for declared arguments, `${AMC_SKILL_DIR}`, `${AMC_WORKSPACE}`, and `\$` for a literal dollar. Values are inserted literally and never expanded again; an undeclared `$word` stays as written. The arguments are also the user prompt of the turn, as before; a bare `/name` still uses the description and leaves the body exactly as written, every placeholder included (an `awk '{print $1}'` example survives; the frame still names a directory skill's directory). The text is tokenized into words only when a `$N` or `$name` placeholder needs them, and quotes that do not balance fall back to whitespace words, so a prompt is never refused for an apostrophe or its length. Limits, applied only to what is substituted: 16 KiB of arguments, 32 words, 1 MiB rendered. Substitution and its digests apply on every surface that resolves `/name`: `agent-loop run`, chat, and the shared ACP/SDK/Studio session.

The attribution frame stays true after substitution: it names the file and its sha256, the operator-supplied arguments and their sha256, and the rendered text's sha256, and states that the substituted text is user data. When arguments were given but only `${AMC_SKILL_DIR}`, `${AMC_WORKSPACE}` or `\$` were replaced, it says no operator argument was inserted and still gives the rendered text's sha256. For a directory skill it also names the directory and lists regular files beside `SKILL.md` (names and sizes, at most 64) so the model knows what `fs.read` can reach; nothing but `SKILL.md` is read into the prompt.

Intentional differences: no `` !`command` `` shell injection in prompt files (prompt text never runs commands), no `context: fork`, no `hooks` or `agent` fields, and `allowed-tools` never grants.
