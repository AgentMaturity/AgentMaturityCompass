# Native skills

A skill is a directory containing a `SKILL.md` that opens with a frontmatter block. The directory names the skill, with a slash-command name; `name` may be left out and must match the directory when given. Without a `description`, the first line of the text describes the skill. Skills remain attributed workspace text; loading one grants no tools, credentials or execution authority. `{{variables}}`, shell syntax and examples in its body remain literal.

Explicit workspace and home anchors are resolved to their actual filesystem paths first, including macOS `/var` aliases. Discovered skill roots, directories and files must still contain no symlink components.

Discovery starts with the `skills` directory of AMC's home (`~/.config/amc`, or `AMC_HOME`), in every run: `amc agent-loop run` and `chat`, the SDK, ACP and the chats in Studio. A skill there loads only after a person accepted it (see "Who loads what"), and then in every folder, trusted or not. `--credentials-home` names another home to read instead. Within a Git repository, it then visits each directory from the nearest repository root through the current workspace, reading `.agents/skills` before `.amc/skills` at each level. More specific directories override ancestors, and all of them override the home; `.amc/skills` wins over `.agents/skills` at the same level. Both Git directories and worktree `.git` files define repository boundaries. Without a Git marker, discovery reads only the explicit workspace. It never imports ambient skills above the repository. An unreadable boundary or exhausted 64-directory ancestor search refuses discovery rather than claiming that no repository exists.

Use the existing run command to inspect discovery without creating a session:

```sh
amc agent-loop run --list-skills --json
amc agent-loop run --list-skills review --json
```

A skill's text reaches the model inside AMC's fence (see "Memory files" in AGENT_LOOP_CONTINUITY.md), and AMC scans each skill's description and body. A skill whose text the scan flags is withheld from the model: `skill.load` does not list it (its description says how many are withheld) and refuses it by name, saying why. A person can still load it for one turn with `/name` in `amc agent-loop run` or `chat` at their terminal, which counts as accepting it and is recorded as such; the SDK, ACP, Studio and automated paths refuse a flagged skill. A bare `/name` of a flagged skill sends "Run the skill <name>." rather than its description. The text then arrives fenced, framed as untrusted, with the findings named by line of the file. Withholding removes the offer to the model only: under `amc init --coding`, `fs.read` cannot read skill files (`.amc` is denied and dot folders are outside its `./**` allowlist), but a shell command a person approves can still read them. Each finding is recorded once in the session's signed record and shown by `amc session show`. A skill marked `user-invocable: false` whose text is flagged cannot be loaded at all until its text changes. Findings name the source line, the view that matched (such as base64) and the rule. A scan limit also produces a finding. See [the shared text scan and its limits](AGENT_LOOP_CONTINUITY.md#how-the-shared-text-scan-works).

The list reports winning sources, content digests, model-invocation availability, problems and a separate versioned discovery observation. Named inspection also prints the exact literal body. Incomplete discovery exits unsuccessfully. `disable-model-invocation: true` hides a skill from the model's advertised catalog and `skill.load`; the operator can still inspect it and invoke `/name`.

The historical catalog digest continues to identify admitted names and content bytes, independently of location or discovery diagnostics. The separate observation digest includes sources, root coverage and problems. Each catalog build is a fresh observation. The existing model-selected load path rereads the catalog; neither listing nor a previous successful observation approves later bytes.

Discovery limits are 64 roots, 2,048 names in the skill and command folders, 64 KiB per skill, 8 MiB of their text in total and 64 diagnostics. AMC's home, each outside folder and the project's folders are counted apart. Missing roots are ordinary absences. Unreadable roots, stat failures, malformed or duplicate frontmatter, nonregular files, symlinks, invalid UTF-8, source changes and limit refusals remain visible. An unreadable higher layer suppresses uncertain lower-layer winners. A failed named override never revives an earlier version. A source change during discovery prevents publication of potentially stale winners.

Filesystem access reuses AMC's contained, nonblocking, no-follow reader and checks source witnesses before publishing. Node has no `openat`; a parent swapped away and restored entirely between checks is outside these checks' observation model. Skills are untrusted prompt data and never executable packages.

Shared native sessions used by ACP, Studio and the SDK also resolve `/name` before enqueueing a turn. In ordered image or audio input, a command in the first text part replaces only that part; every later part retains its position and bytes. Input beginning with media remains literal. The selected skill contributes only during that turn. A later ordinary turn has no active skill context; previously committed snapshots remain signed history.

## Ready tasks that come with AMC

Type one of these in `amc chat`, in the chat on the page, or behind `amc agent-loop run`:

- `/review`: the AI reviews your change and tells you what is wrong with it.
- `/security-review`: the AI looks for security faults in your change.
- `/simplify`: the AI tidies up your change without changing what it does.
- `/init`: the AI looks at the folder and writes `AGENTS.md`, the first instruction file for AIs.

The first three look at everything this chat changed. Write `/review 3` for answer 3, `/review last` for the last answer,
or `/review git` for all open changes of a Git folder. More words are your own wish: `/review git Look at the names`. On
the page "Changes", the button "Let an AI review this" sends the changes that you see as your next question.

AMC puts the changed lines into the question, so the AI needs no tool to see them. Keys are hidden, and the signed rules
of the folder still count: a file that they close to `fs.read`, and a file that usually holds keys, is named without its
text. At most 100,000 characters go along. When a file is missing or cut, the question names it. When nothing changed,
AMC says so and asks the AI nothing. The lines go to the AI company that answers this chat.

A review is the opinion of an AI. It can miss faults, and it is no yes of a person. `/simplify` and `/init` change files
only as every other answer does: AMC asks you first.

An AI cannot start these tasks by itself. Their texts are a part of AMC, so nobody has to accept them. A skill of your
own with the same name takes their place, and then AMC adds no change to the question.

## Skills from other programs, tiers and reviews

**Where a skill of your own belongs.** A skill is a folder with a file `SKILL.md`. Put it into `~/.amc/skills/<name>` for all
folders, or into `.amc/skills/<name>` for one folder. One in `~/.amc/skills` waits for your yes; `amc skills review` shows it
and asks. `amc skills list` names both places.

AMC also reads the skills other programs use, where they are: `~/.agents/skills` (the home folder that Codex, Cursor,
Gemini CLI and others share), `~/.pi/agent/skills` (pi's), `~/.claude/skills` (Claude Code's) and, in a folder you have
trusted, the project's `.pi/skills` and `.claude/skills` beside each `.amc/skills` AMC reads. The folder of commands beside each
of them is read too (`commands` in a folder of Claude Code, `prompts` in one of pi), so `/name` starts a command where it is,
after one review. AMC reads it
apart: a skill wins over a command of its name, and a link among the commands costs no skill. `~/.agents/commands` is not read.
These skills never shadow AMC's own: the order, lowest first, is `~/.agents/skills`, `~/.pi/agent/skills`, `~/.amc/skills`,
`~/.claude/skills`, the skills of plugins you added, the project's `.pi/skills`, its `.claude/skills`, then AMC's own folders as
described above. When two skills
share a name the later one wins and the listing names the one it hides. Each new root is read on its own, with the same
limits and the same refusal of symbolic links, so a broken or linked `~/.claude/skills` cannot hide AMC's own skills; it
is listed as unreadable. A linked skill inside a folder is listed and refused on its own; its neighbours stay.

Every skill now has a tier:

- **signed**: a `SKILL.sig.json` beside `SKILL.md` signs the skill's digest, and the signing key is admitted for the
  `release` purpose by this machine's signed trust list (see TRUST_LIST.md). A key the file carries, a workspace key or
  `--pubkey` never makes a skill signed. `amc skills sign <name> --key <private.pem> --pubkey <public.pem>` writes the file.
- **reviewed**: a person accepted this exact version on this machine with `amc skills review`.
- **unreviewed**: neither.
- **builtin**: one of the four ready tasks that come with AMC, compared with the text in the program at each use.

The digest covers every file in the skill's folder, not only `SKILL.md`: the model can read the others too.
Changing any byte makes a new digest, so a review or a signature no longer applies. A skill folder with a symbolic link
or special file anywhere in it, a file name with a space or another character outside letters, digits, `.`, `-` and `_`,
more than 256 files and folders, more than 2 MiB or more than 6 folder levels cannot be reviewed or signed; the listing
says which.

Who loads what:

- A skill from the project's own `.amc/skills` or `.agents/skills` (in a trusted folder) loads as it did before, whatever
  its tier, unless it carries a mark (below) or the organisation floor sets `extensions.unreviewedSkills: false`, in
  which case only signed skills load.
- Every other skill (from AMC's home, `~/.amc/skills`, the folders of another program, a plugin) and
  every marked skill loads only when it is signed or reviewed. Until then `amc skills list` and `amc agent-loop run --list-skills` show it as not
  loaded, with the reason; the model is told nothing about it, not its name, its description or its text, and `/name`
  tells you why it does not load and how to review it.
- When AMC's scan flags the text of such a skill, it is **quarantined**: it does not load even if signed, until a person
  reviews it. After a person accepts it, the earlier rule still applies: the model is not offered it, and you load it
  with `/name` at your terminal. The scan reads every text file of the folder, SKILL.md included, for key-shaped
  secrets (an AWS, GitHub, OpenAI, Anthropic, Stripe, Google, xAI or Slack key, a private key, a JWT, a labeled API key, a password in a URL or an authorization token) and for
  irreversible commands (`rm -rf` on `/`, `~`, `$HOME` or `*`, with the flags combined, separate or long as in
  `rm -r -f /` and `rm --recursive --force /`, up to 12 flag words with the target as the first operand, `git reset --hard`, `git push --force`, or a `git push` with
  a `+` token (quoted or not) later in the same command, unless the token is only a number such as `+1` or `+1.2.3`,
  so `git -C repo push origin "+main"` is flagged and `git push, then I gave it +1` is not, `git clean -f`, `DROP TABLE`, `TRUNCATE TABLE`, `mkfs`, `dd` onto a device).
  `amc skills review <name>` names each finding by type and line, never by the matched text, and lists five of a
  file's findings (not necessarily the first five by line) followed by how many more were found. These findings quarantine a skill until it is reviewed, but they do not keep an
  accepted skill from the model: only the instruction findings in SKILL.md do that.

A mark means a skill needs a review even in the project's own folders. A skill gets one when a file tool of an agent writes into
it (the mark is written before the file is), when it changes during a session by any means, when
`amc import --skills-and-settings --write` copied it in, and when it came from a plugin.

A skill written or changed during a session never loads in that same session. When a session starts, AMC records every
skill it can find with its digest: each `.amc`, `.agents`, `.claude` or `.pi` folder holding `skills` or `commands` (`prompts` in one of pi) anywhere
under the workspace (any letter case; `node_modules`, `.git` and common build folders are skipped; links are not
followed), the folders above the workspace up to its Git root, AMC's home, a `--credentials-home` folder, `~/.agents`,
`~/.pi/agent`, `~/.amc`, `~/.claude` and added plugins. The search stops at 8 folder levels, 4,000 folders or 2,048 skills; if it stops early, the session
records that and `amc session show` says so. Every way a skill loads (the model's `skill.load`, a person's `/name` on
any surface, a delegated sub-agent's `skill.load`, which uses its parent's start, and `paths` offers) compares the skill
with that start at the moment it loads: a skill that was not there, or is different now, is refused for the rest of
the session and marked at once, and the session records the change (name, folder, digests; never the text). The same
comparison runs after every step and, when the session closes, after its sub-agents and background jobs have stopped.
If a mark cannot be written, no skill loads for the rest of that session, and the session records why. A resumed
session keeps the start of its first run. The start is also kept in `<AMC home>/state/skill-sessions/` until the session
closes cleanly; if a session process dies, the next session in that workspace compares what it left, marks every skill
that differs and removes it before anything loads.

Reviewing. `amc skills review` goes through all skills that wait for you. It prints the text of each one (control characters
escaped) and what the scan found, names every other file of it, and asks: `y`, `n` or `q`. At the end you type the vault passphrase
once, and it counts for the ones with a yes. `amc skills review <name>` does this for one skill, and `amc skills accept <name>` is the
short way for a skill that you know. A skill that AMC holds back gets no such question: read it with `amc skills review <name>`, and
accept exactly that version with the command that AMC prints below its text. `amc skills inbox` lists the ones that wait. Without a terminal `amc skills review <name>` prints
the text, the digest and the exact command for that version: `--accept <digest>` or `--reject <digest>`. A digest that is not the
current one is refused.
Review, sign, add-plugin and `import --write` need you at an interactive terminal (no AI-agent marker, the workspace
not in agent mode, input from a terminal, as `amc trust workspace` checks), and then you type the word asked for
(`accept`, `reject`, `sign`, `add`, `import`) and then the vault passphrase at the command's own hidden prompt (refused
while `AMC_VAULT_PASSPHRASE` or `AMC_VAULT_PASSPHRASE_FILE` is set; a workspace without a vault asks for the word only);
a flag or a pipe never answers. This shows an interactive terminal and knowledge of the passphrase, not that a person
is there: a process running as you that can type into a pseudo-terminal and knows the passphrase passes too (plan item
HP-49). Known limit: with
`--unsafe-unconfined-shell`, an agent's shell runs as you, so this check, and the file permissions of your own account,
are the only barrier (with AMC's confined shell, the sandbox also keeps it out of AMC's home, `~/.agents` and `~/.claude`). Decisions
are kept in `<AMC home>/state/skill-trust.json`, outside every workspace. Like folder trust, they are machine-local and
not signed; a session's evidence shows each skill's tier when it is offered or loaded. If that file cannot be read, no
skill outside the shipped ones loads until you move it aside.

Reviewing in the browser. Sign in as the workspace owner on the computer running Studio. `GET /api/v1/skills` lists every skill as
`ready`, `waiting`, `changed` or `refused`, and says why. `GET /api/v1/skills/<name>` shows one of them whole: its text,
its files, what the scan found in each, the addresses it names, and the limits AMC applies.
`POST /api/v1/skills/<name>/decision` accepts or removes exactly the version that was read (the request carries its
digest) and asks for the owner's password. The password is checked as for an electronic signature and under the same
limit on wrong passwords (`docs/ELECTRONIC_SIGNATURES.md`); it stands in no answer, log or record. Before it does
anything, AMC writes the row `SKILL_DECIDED` into the workspace's evidence: the id and the name of the user, the skill,
the decision, the digest and the places, never the text. When it could not finish, `SKILL_DECISION_FAILED` follows. A
decision holds for every place with this exact version. Only an owner with a workspace account can read and decide here:
the administrator key, the demo and a session of the multi-workspace router cannot. Nobody can decide while an AI agent runs
AMC. Who decided is kept in `<AMC home>/state/skill-deciders.json`, which is no more signed than `skill-trust.json`. A
skill whose own text the scan flagged can be accepted there, but it stays `refused` in the browser; a person can use it in
the terminal.

The addresses are a hint for the reader, not a check. AMC lists what it sees in the texts it shows: what begins with
`https://` or another `name://`, names such as `www.example.com`, `example.com` or `example.sh/install`, four-part
numbers, and mail addresses, at most twenty of each (`more` says how many are left out). It marks the ones that the
version accepted last did not name. For that it keeps fingerprints of them with each decision in the browser; after a
decision in the terminal it says that it cannot tell. A file whose text AMC does not show (it usually holds keys, is not
text, or is too long) is not looked into and is named in `leftOut`. An address can be written in ways that AMC does not
see, so an empty list does not say that a skill reaches nobody.

Removing rejects that version and, when it stands in AMC's home, moves its folder to `<AMC home>/removed-skills/`.
Nothing is deleted: the list goes on showing it, and accepting it again moves it back. A skill in a project or in another
program's folder stays where it is and only stops loading.

Keeping a way of working. `POST /api/v1/skills` takes a name, a one-line description and nonblank steps that a person read and changed,
and saves them as a skill in AMC's home. That one step also accepts it, because the same person has just read it, and the
list then says "Kept from a chat". A text that holds what looks like a key or a password, or that the scan flags, is not
saved, and the answer names the line.

When a skill from a new folder and one from a later folder share a name, the later one wins, except that a skill that
does not load never hides one that does: the loadable one stays, and the listing shows both. The scan reads every text
file in a skill's folder, not only `SKILL.md`; a file AMC cannot scan (binary, or over 256 KiB) keeps a skill from a new
folder quarantined unless it is signed. `amc skills review` lists every file with its size and scan result. The digest
covers each file's bytes, whether it is executable, and every folder.

Each session records, with its first model request, the skills it started with and what discovery decided (every skill
offered with its tier, source and digests; every skill not loaded with its state). Each `skill.load` row carries the
tier, the source and the folder digest, and a person's `/name` load is recorded with its name, tier, digest and source.
Both name the tools that the skill closed. `amc session show` lists all of them. Older sessions show "tier not recorded".

### `paths`

A skill can name `paths` in its frontmatter: relative globs such as `src/**/*.ts`. The model is offered that skill only
after the session read or wrote a matching file; a person's `/name` is not affected. `*` matches within a folder name,
`**` across folders, `?` one character; there are no braces or classes. Limits: 16 globs per skill, 256 characters and 8
wildcards per glob (runs of `*` count as `**`), the most recent 512 files touched, and 16,384 glob characters across all
skills (skills past that are never offered by `paths`, and `amc skills list` says so). A glob that starts with `/` or
climbs out with `..`, or breaks a limit, makes the skill a listed problem. Files named only in your prompt do not count.

### Claude Code plugins

`amc skills add-plugin <folder>` adds a plugin from a folder on this machine that holds `.claude-plugin/plugin.json`.
AMC reads `name` and `skills` (default: the `skills` folder; each path must stay inside the plugin folder), and the
command files in its folder `commands`. They appear as `<plugin>:<skill>` and load only once reviewed or signed. When the
manifest names other places for its commands, AMC leaves the folder `commands` out, as Claude Code does. Its hooks, MCP
servers and agents are counted, in the manifest and in the usual places (`hooks/hooks.json`, `.mcp.json`, `agents/`), and
never started. The MCP servers of a plugin that Claude Code installed can come along on their own, each after your look
([Bring your things](NATIVE_MCP.md#bring-the-ones-you-have-already)). If the manifest changes, AMC stops reading the plugin until you add it again.

The page **Add-ons** (Connections, then Pro) shows every plugin that you added, where it came from, which version it is,
how many of its skills work and how many wait. An owner at this computer does the same there as in a terminal:

| On the page | In a terminal |
|---|---|
| The list | `amc skills plugins` |
| The switch on a card | `amc skills plugin off <name>`, `amc skills plugin on <name>` |
| **Remove it** | `amc skills plugin remove <name>` |
| **Add a plugin** | `amc skills add-plugin --git <url> [--commit <sha>]` |
| **Look for a newer version** | `amc plugin update [name]` |

A plugin that is off brings nothing into any chat, also not when you type a name. Its place in the list and your decisions
about its skills stay. Removing sets the copy that AMC fetched aside, under `<AMC home>/removed-skills`. A plugin that you
added from your own folder keeps that folder.

On the page you type an address. Without a version AMC takes the newest one. You can also name a branch, a tag or a whole
commit, or paste a link that holds one. AMC fetches twice: once to show what is in
the plugin, and once more, after you typed your password again, to keep it. The second copy must have the same files as the
first. Before each fetch AMC writes a signed row with the address, the version and who asked.

**Look for a newer version** asks the address that the plugin came from, once, and only when you press it. When you named
a branch or a tag at the start, AMC looks there. It shows the version, its date and which files are different. After your
yes the newer one takes the place of the one you have, which AMC sets aside, and its skills wait for your reading again.
Without a name, `amc plugin update` does this for all plugins that came from an address, one after the other.

`amc skills add-plugin --git <url>` fetches a plugin from git, at the newest commit or at the one that `--commit` names.
AMC was tried with repositories on the same computer, and it has never fetched from a public one. The rules for the terminal and the page:

- You run it at an interactive terminal; an AI agent's process, or a workspace in agent mode, is refused before anything
  is fetched. AMC has no signed host allow-list for skills or extensions, so you confirm the host by typing it (for
  example `github.com`), and then type `add` once the plugin's manifest has been read.
- A commit must be the full 40-character lowercase id, and a short id is refused. Whatever you name, AMC shows the full id
  that came and keeps exactly that one. A SHA-256 repository
  (64-character ids) is not supported. The server must allow fetching a commit by its id, as GitHub does.
- Only `https://` URLs are accepted. `ssh://`, `git@host:path`, `file://`, `ext::`, a URL with a user name or password, a
  URL that starts with `-`, and one with spaces, control or non-ASCII characters are refused.
- AMC runs the system `git` with an argument list (no shell) and a fresh environment (`GIT_CONFIG_NOSYSTEM=1`,
  `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_TERMINAL_PROMPT=0`, empty `GIT_ASKPASS`, `GIT_LFS_SKIP_SMUDGE=1`,
  `GIT_ALLOW_PROTOCOL=https`, `HOME` set to the empty temporary folder so no `~/.gitconfig` or `~/.netrc` is read), and
  with hooks, filters, LFS, symbolic links, fsmonitor, submodules, credential helpers, redirects and every protocol but
  https turned off. It runs `git init`, `git fetch --depth=1 --no-tags --no-recurse-submodules -- <url> <sha, branch, tag or HEAD>`,
  checks that `FETCH_HEAD` is exactly the commit that you named, if you named one, and lists the tree before checkout: a symbolic link, a submodule or any entry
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
  folder, so each of its skills needs a new review. AMC sets the folder of the earlier commit aside.

### Get one skill from an address or a folder, and give one away

Under **Skills**, "More skills" has two more ways in. An owner at this computer can use both. Every copy waits until
somebody reads and accepts it, and nothing is replaced: when a skill of the same name is there already, AMC says so.

- **Get one from an address.** Paste the link to a skill's folder, or the address of a repository. Without a
  version AMC takes the newest one; you can also name a branch, a tag or a whole commit. AMC writes a signed row,
  fetches that version, and lists the folders that hold a `SKILL.md`, up to 200 of them. Tick the ones that you want. After
  your password AMC fetches the same version again and copies those folders. The rules of the fetch are the ones above.
  A version whose tree is large is no problem, because AMC writes out only what you ticked, up to 256 files and 2 MB at
  once. Git itself still loads the whole version, and it has two minutes for that.
- **Look for a newer version**, on the page of a skill that came from an address. AMC asks that address once, and only when
  you press it. It shows the version, its date, which files are different, and the instructions side by side. When you
  take it, the one you have goes among the stopped skills, where you can go back to it, and the new one waits for your
  reading. For a skill that came before AMC kept the exact place, take it from its address once more.
- **Take one from a folder.** Choose the folder that holds the `SKILL.md`, or one file. The page leaves files whose name
  begins with a dot where they are. A folder can have 256 files and about 700 KB.

A copy holds plain files only: no program in it can be started as one. AMC leaves out files that usually hold a key, and
every file in which it sees a key. The page lists what stayed behind. A skill takes its name from `name` in its file, or from its folder.

**Save it as a file**, on the page of a skill, gives you a file for somebody else: the `SKILL.md`, or a ZIP of the folder
with its signature when it has one. AMC refuses when it sees a key in it and names the line. When something looks like an
email address, a phone number or the like, AMC names the place first and you decide. AMC cannot see everything, so look yourself too.

| On the page | In a terminal |
|---|---|
| **Get one from an address** | `amc skills get <address> [names] [--commit <version>] [--path <folder>]` |
| **Look for a newer version** | `amc skills update [name]` (without a name, all that came from an address) |
| **Save it as a file** | `amc skills save <name>` (writes the file into the folder where you are) |

### Importing from Claude Code or Codex

The skills in `~/.claude/skills`, `~/.pi/agent/skills` and `~/.agents/skills` need no copy: AMC reads them where they are and they wait for your
review. A copy in AMC's home stays as it is when the other program changes or removes its own.

`amc import <folder> --skills-and-settings` reads a Claude Code folder (`~/.claude` or a project's `.claude`) or a
Codex folder (`~/.codex`) and reports what it found; it writes nothing. The report refuses what the copy would refuse,
for the same reason, so "would-copy" means the skill can be copied and then reviewed. With `--write` (and your typed
`import` at a terminal) it copies each skill into a temporary folder in AMC's home, checks it, and moves it into AMC's home `skills` folder only when all of it copied
(never over an existing one, never through a link; a linked or broken skill is refused and reported, the rest go on),
and marks it imported, so it waits in
`amc skills inbox`. Settings are never applied: permission allow rules are reported and left out, because AMC never
loosens its policy from another tool's settings; deny rules are printed so you can add them to AMC's policy yourself.

Each session's [harness record](HARNESS_RECORD.md) names the skills it was offered (name, tier, source and
digests), so `amc harness diff` shows when a skill was added, changed or reviewed between two sessions.

### Everything at once: `amc bring`

`amc bring` shows what this folder and your home folder have from Claude Code, Codex and pi. Each kind has one line: how
many there are, how they stand, and the command that goes on. Until your first answer on this
computer, `amc chat` names this command when Claude Code, Codex or pi has a folder in your home folder.

```text
$ amc bring
From other tools, in this folder and in your home folder. The files there stay as they are.

Skills and commands: 4 wait for your yes, 1 of Codex can be copied.
  amc bring skills
Tool programs: 2 can come along.
  amc mcp bring
Helpers (your own agents): 1 can come along.
  amc bring helpers
Hooks: 3 of Claude Code do not run in AMC.
  Type amc up, open the page Hooks and press "Take over hooks".
? Go through them now? Each step asks you before it changes anything. (Y/n)
```

- The list only reads. With a pipe, in a script and for an AI the command ends there.
- At a terminal AMC offers to go through all of it. Each step is the command of its line, with its own questions and its own
  yes.
- `amc bring skills` copies the skills and commands that only Codex reads, and then goes through all that wait.
  `amc bring helpers` shows each agent of yours from Claude Code with its words, its tools and what stays behind. It saves
  the ones that get a y.
- In a folder that you do not trust yet, the first line says so, and the files of that folder stay closed. AMC shows what
  your yes does before it asks for it, and Enter means no. After a yes the list starts anew. After a no AMC goes on with
  what stands in your home folder.
- In a folder where you never used AMC, the first step sets AMC up there. In your home folder AMC only shows the list,
  because it keeps no records in a folder that holds its own files.
- Rules that forbid, instruction files, old chats and settings of the other programs have a line too. For the values that
  Claude Code sets for its commands (`env` in its settings) AMC names them and copies no value.

### Bringing things over in the browser

In Studio the owner who signed in can copy more than skills from Claude Code and Codex on the same computer. AMC looks
into `~/.claude`, `~/.claude.json`, `~/.codex` and `~/.agents/skills`. It opens files there for reading only, follows no
link, and starts nothing. It lists all the things it finds. Choose up to 1,000 at a time to preview and copy.
When both the original skill and the copy await review, you see one card for the copy in AMC's home.
If the original already works and the copy still waits, you can see both.

| In Claude Code | In Codex | In AMC |
|---|---|---|
| `skills` | `skills`, `~/.agents/skills` | A skill in AMC's home that waits for your review |
| `commands` | `prompts` | A command in AMC's home that waits for your review |
| Tool programs (MCP servers): from `~/.claude.json` the ones for every project and the ones of the open folder, and the ones that installed plugins bring | Tool programs, after you press **Ask Codex for its tool programs** | A saved tool program that is off until you allow its tools. The ones of the open folder are saved for this folder only |
| `CLAUDE.md`, `rules`, the notes in `projects/*/memory` | `AGENTS.md` or `AGENTS.override.md`, `memories` | Single lines. You choose which of them About you keeps |

AMC leaves the other program's sign-in settings, automatic hooks, start rules, allow rules and chats behind.
A skill can contain scripts or describe hooks in its text. AMC copies those files as data and runs none of them during import. The answers to
"what is there", to a preview and to a copy say so each time, in `stays`. AMC leaves out what it recognizes as a key, so
read each text and start command before you copy it. Sub-agents, the hooks and helpers of plugins, and the tool programs
of other folders stay where they are too. For the skills and commands of a plugin, `stays` names the command that adds
them: `amc skills add-plugin <folder>`. A file `.mcp.json` in the open folder is listed as **This folder**, once you trust that folder.

AMC does not read Codex's `config.toml`. When you press the button, AMC starts your own Codex once with
`codex mcp list --json`. Codex then asks each address on its list whether it wants a sign-in. AMC itself calls nobody.
It keeps the names of the settings and drops their values.

| Address | What it does |
|---|---|
| `GET /api/v1/bring` | Says what is there: names and sizes. `here` says how many hooks, kinds of helper, forbidding rules, skills and commands the open folder has. AMC opens the files with hooks and rules only in a folder that you trust. |
| `POST /api/v1/bring/preview` | Shows for each chosen thing the text that would come, what is different in AMC, what stays behind and why, what to know first, and which keys a tool program needs. One `digest` stands for all of it. |
| `POST /api/v1/bring/codex` | Starts your own Codex once and asks for its tool programs. |
| `POST /api/v1/bring/apply` | Takes the things and the digest of the preview. AMC reads everything again and copies it only when it is still what the preview showed. |
| `POST /api/v1/bring/undo` | Takes back what one copy added. |
| `POST /api/v1/bring/pasted` | Cuts up to 200,000 characters of pasted text into single lines. AMC keeps nothing of it and asks no AI. |

- **Files that usually hold keys** stay behind unopened: `.env` and `*.env`, `*.pem`, `id_rsa`, `credentials.json`, `.credentials.json`, `auth.json`, `token.json`, `.npmrc`,
  `.ssh`, `secrets` and the others that `skill.load` keeps closed. Another file of a skill stays behind when AMC finds a key
  of a known shape in it. This includes recognized API key assignments, passwords in web addresses and authorization
  tokens. If AMC finds one in a skill's main text or a command, it leaves the whole item behind. It names the line.
  AMC cannot recognize every key. The preview lists the other files of a skill without showing
  their text, so look into them yourself.
- **Tool programs** keep their command or address, and only the names in `env` and `headers`. AMC drops every value and
  gives each name a reference of its own, such as `MCP_TICKETS_TICKETS_KEY_45A5C622`. The end is made from the name of the
  tool program, so no other one gets the same reference. Save the key again with
  `amc credentials set MCP_TICKETS_TICKETS_KEY_45A5C622`; for a header that is the whole value, `Bearer` included. When a key may
  stand in the start command or address itself, the tool program does not come: something shaped like a key, or a value behind
  a name such as `--token`, `API_KEY=`, `Authorization:` or `-u name:`. AMC cannot recognize a key that stands alone and looks
  like an ordinary word, so read the command in the preview.
- **No chat can use a tool program yet** when it was brought. Open it under **Connections**, **Tool programs** and press **Look at its
  tools**, or type `amc mcp review tickets`. AMC then starts it, shows its tools and asks you. In a terminal,
  `amc mcp bring` copies tool programs too ([NATIVE_MCP.md](NATIVE_MCP.md#bring-the-ones-you-have-already)).

- **Nothing is replaced.** AMC keeps one skill or command of a name, and one tool program of a name. Every copy waits for
  you, also when you accepted the same version there before.
- **Lines** come from instructions, notes and pasted answers. In a pasted answer every line is a point of its own, with or
  without a dash. In a file a sentence may go on in the next line. A line with an email address, a long number or something
  like a key is marked, and one with a key is not shown. AMC does not see everything: a street address, a date of birth, a
  link to a profile, or a password without a word such as "password" beside it gets no mark, so read each line before you
  keep it. A line that is longer than the 160 characters About you takes has the mark `tooLong`: shorten it first. The page
  sends the lines you choose to About you.
- **Taking a copy back** moves what is still as AMC copied it to `<AMC home>/state/bring/<number>`, which no chat reads.
  What somebody changed, signed, accepted or removed since stays as it is, and the answer names it. Lines that About you keeps are
  removed there.
- **The signed record** has one row for each copy and one for each time a copy is taken back: who, when, from which program,
  how many, and one digest over all of them. That is the SHA-256 of the digests of the single things, one on each line, in
  the order of `<AMC home>/state/bring/<number>.json`. When some things could not be saved, one more row says how many came,
  with one digest over those. The record holds no name and no text.

## A skill's other files

A loaded skill tells the model which other files it brings: the files beside `SKILL.md` and those directly inside
`scripts`, `references` and `assets`, by path and size, at most 64. The model reads one with `skill.load`, giving the
skill's `name` and the `file`, for example `references/guide.md`. Any other file inside the skill's folder can be read the
same way when the instructions name it.

- Nothing outside the skill's folder is read: `..`, an absolute path and a link are refused.
- Only text, up to 256 KiB for each file. `SKILL.md` itself is loaded by leaving `file` out.
- Files that usually hold keys stay closed, accepted or not: the paths that the coding starter policy closes for `fs.read`
  (`.env`, `*.pem`, `id_rsa`, `credentials.json`, `.npmrc`, anything in `.ssh` or `secrets`, and so on). The model is not
  told their names. A file with an ordinary name is refused too when AMC's scan finds something shaped like a key in it.
  This is about `skill.load`: a command that an agent may run can still read any file the person can read.
- The rules for the skill hold for its files: one that is held, or changed since a person accepted it, hands over nothing.
  A file the scan flagged is withheld until a person accepted the skill, and then arrives marked as untrusted data. A
  signature does not replace that: it says who made the skill, not that somebody here read it.
- A skill the model may not start (`disable-model-invocation: true`, or a flagged text) has its files read only after a
  person started it with `/name` in the same run. In a chat that was put away and goes on, they start it once more.
- A skill that closes tools (`disallowed-tools`) closes them before any of its files is handed over.
- The text arrives inside AMC's fence, and the session record names the file and its digest, never its text.

`skill.load` is a tool like any other, so it runs only where the signed tools policy lists it
(`name: skill.load`, `actionClass: READ_ONLY`). Without it, a person can still start a skill with `/name`, and the model has
its instructions but not its other files. The lists that `amc init` writes hold it. In a folder that is older,
an owner adds it with one press or one command, as the next section says.

## Take many skills into use at once

When you come with many skills of your own, you do not have to accept them one by one. On the page **Skills**, tick the ones you
want and press **Read the ones I ticked**. AMC shows you every text and file of them in one box, and one password below counts for
all, up to 50 at once. In the terminal, `amc skills review` goes through all that wait. `amc skills accept weekly-report
meeting-notes` takes the ones that you know already, without showing their texts.

On the page and with `amc skills accept` this works only for a skill that waits, that AMC could read whole and in which its scan
found nothing. A skill with a file that usually holds keys, such as `.env`, has to be opened by itself, because AMC does not show
that file. AMC cannot see everything, and it says so before you type the password. Each skill gets a signed row of its own
that says whether AMC showed all of its text (`textOpened`), and its card says "from the list". In the terminal AMC prints the
main text only, so a skill with more files has `textOpened: false` there. Every other skill has to be opened and read
first. When one changes while you decide, AMC leaves it out, accepts the others and names both.

The page also finds a skill by a word, and shows only the ones that wait, are in use or are stopped, or that come from one place.

## Your skills in a chat on the page

A question that starts a skill stands in the chat as you typed it, such as `/letter Rosa`. The signed row of the start holds the name, and `nameAlone` when no word followed it. A question that you send while an answer is still being written stands there without the name. In a chat from before this version, the description of the skill follows a name that you typed alone.

## Your skills in the terminal chat

`/skills` lists the skills that work, with a number each. Type the number and your words, and AMC sends them as `/name words`. `/skills letter` lists the ones with that word. `/skills waiting` names the ones that wait for you, why, and the command that shows each one. The chat decides nothing about a skill: decide on the page **Skills**, or with `amc skills review` in another terminal.

A skill that is new or changed counts in the next chat. "Only when I ask" counts at once. **Read again** on the page reads the folders anew. A skill of yours with the name `skills` or `hooks` does not start in the terminal chat, because AMC's own command has that name.

## The AI picks a skill, or only when you ask

An AI can start a fitting skill by itself. You can also keep that for you, for one skill or for all of them. Then the AI starts
a skill only when you type its name.

- **In the browser.** The page **Skills** says how it is now. While the signed list of tools lacks the tool, it has the button
  **Let it pick**. An owner types the password, and AMC adds `skill.load` to that list, keeps your comments in it, and signs it.
  Afterwards the same place has the switch **Only when I ask**. The page of one skill has **Only when I ask for it**.
- **In the terminal.** `amc skills by-itself on` and `amc skills by-itself off` do the same for all skills. With a name at the
  end they do it for one: `amc skills by-itself off weekly-report`.

Closing needs no password, because it only takes something away. It counts at once, also in a chat that is open. Opening needs
the password and counts from the next chat on, because the AI reads the list of skills when a chat starts. When AMC had to add
the tool, chats that are open and use the folder have to be started again.

It works in chats that use the folder of the workspace, and in the terminal. A chat without a folder has no tools, so you type
the name there.

A switch belongs to the place of a skill, so it stays when the skill changes. AMC keeps the switches in
`<AMC home>/state/skill-switches.json`, for all folders on this computer. When AMC cannot read that file, no AI starts a skill by
itself, and the page names the file. A skill whose own file says `disable-model-invocation: true` stays closed until you change
that file. A skill with `user-invocable: false` cannot be closed this way, because then nobody could start it.

The AI hears of 40 skills at the start of a chat, the first by name. The page Skills names the ones left out. Close some that
the AI does not need, and there is room for others. Each change leaves a signed row (`SKILL_SWITCHED`, `SKILL_TOOL_ADDED`)
with the name and the fingerprints, never the text.

## Command files, frontmatter fields and `$ARGUMENTS`

Beside every `skills` root, a `commands` directory (`.amc/commands`, `.agents/commands`, `<AMC home>/commands`, `~/.amc/commands`, and `.claude/commands` and pi's `prompts` of a trusted project and of the home folder) holds command files: `<name>.md` invoked as `/name`, and `<ns>/<name>.md` (one level deep) invoked as `/ns:name`. A command file is a skill without a directory: same frontmatter, same catalog, same digests, same layering. `name` may be omitted (the file name is the name; a stated name must match it) and `description` defaults to the body's first line. A command file may also have no frontmatter at all, as Claude Code's often do; one that a person would still read as having a block is a listed problem, so nothing it forbids is lost without a word: its first line is a `---` line (after blank lines, HTML comments and invisible characters), or a line in it begins with `disallowed-tools`, `disable-model-invocation`, `user-invocable` or `paths`, in any case and with or without quotes. Names are `[A-Za-z0-9][A-Za-z0-9_-]{0,63}` segments; chat accepts `/ns:name` in lowercase. A command that collides with a skill in the same layer is reported, not silently chosen; a later layer's command overrides an earlier layer's skill of the same name as usual.

Frontmatter is YAML (block lists work) with Claude Code's field names. When YAML cannot read a block, or reads a text field as something other than a string, the field is read as the rest of its line instead, the way the earlier parser did, so `description: Deploy: ships the app`, `*important* tool` and `#1 helper` keep loading; `- item` continuation lines still form a list. A repeated key is a problem under both readers.

| Field | Effect |
|---|---|
| `name`, `description` | both optional: the directory's (or file's) name and the first line of the text stand in |
| `disable-model-invocation: true` | `/name` only; never advertised to the model |
| `user-invocable: false` | model only (`skill.load`); `/name` is refused with the reason |
| `argument-hint` | shown by `--list-skills` |
| `arguments: [a, b]` | declared names, fed positionally, for `$a`, `$b` |
| `disallowed-tools: [fs.write, bash]` | the run's registry is narrowed, both when a person starts the skill with `/name` (before the turn) and when the model starts it with `skill.load` (before the first text of it is handed over). The narrowing lasts for the rest of the run, and in a chat or an ACP session for the rest of that session: also when the chat was put away and goes on later, and in a new chat that takes its words or a note about them along. For that, the session record names the closed tools (`closedTools`) before the words that carry the skill's text. A record from before AMC wrote these names closes nothing when its chat goes on. One that cannot be read stops the chat: "AMC cannot tell which tools a skill closed in this chat. Start a new chat." The names of Claude Code's tools are read as the names of AMC's (`Write` closes `fs.write` and `apply_patch`, `Bash` closes `bash`; see `src/skills/claudeToolNames.ts`), and a tool of Claude Code that AMC does not have closes nothing. A name with a pattern, as in `Bash(rm *)`, closes the whole tool, and the page says so. A tool that AMC knows but this chat does not have is closed already. A name that nobody knows REFUSES the run, or the model's load, rather than restricting nothing. Closed along with any tool is everything that hands work to somebody who still has it, whether or not it is defined later: `delegate`, `workflow` and `delegate_continue` (a helper composes its own toolset without the skill), `acp_delegate` and `acp_delegate_permission` (an outside agent brings its own programs). With `bash`, `terminal_open` and `terminal_send` are closed too, because they take the same commands; `job_start` runs its command through `bash`, so it is refused there. `run_code` (the Code Mode transport) cannot be listed; the run is refused with the reason, and the tools it dispatches are what to list. |
| `paths: [src/**/*.ts]` | offered to the model only after a matching file was read or written (see `paths` above) |
| `allowed-tools`, `model`, `effort`, `when_to_use` | parsed and reported only. Workspace text cannot widen a signed tool policy or choose a route. So `allowed-tools` may name anything, `Bash(git diff:*)` included; `disallowed-tools` is obeyed, and closes a whole tool for each name. |

A list field that cannot be read is a reported problem, never an empty list. So is a field that narrows the skill (`disallowed-tools`, `disable-model-invocation`, `user-invocable`, `paths`) when its name is written in any other way: with capital letters, with `_` or a space for `-`, with a quote too few or an invisible character. A field name that mixes Latin letters with those of another script is a problem too, because it can look like one of these.

Arguments after `/name` are substituted into the body in one pass, Claude Code's dialect: `$ARGUMENTS` (the whole text), `$0`, `$1`, `$ARGUMENTS[N]` (0-based, quote-aware words), `$name` for declared arguments, `${AMC_SKILL_DIR}`, `${AMC_WORKSPACE}` (Claude Code's `${CLAUDE_SKILL_DIR}` and `${CLAUDE_PROJECT_DIR}` mean the same two), and `\$` for a literal dollar. 
**Where the counting begins.** `$0` is the first word in Claude Code's way today. pi, Codex and older commands of Claude Code
call the first word `$1`. AMC looks at the command file: one that uses `$1` and names neither `$0` nor `$ARGUMENTS[0]` counts
from 1, and one that names `$0` counts from 0. So "Greet $1 in the way of $2" with `/greet Ann loud` becomes "Greet Ann in the
way of loud". A `SKILL.md` always counts from 0. A file in pi's `prompts` can also say `$@` (all words), `${@:2}` (from the
second word on) and `${@:2:3}` (three words from the second on). In any other file these stay as written.

Values are inserted literally and never expanded again; an undeclared `$word` stays as written. The arguments are also the user prompt of the turn, as before; a bare `/name` still uses the description, fills the paths and leaves every other placeholder as written (an `awk '{print $1}'` example survives; the frame still names a directory skill's directory). The text is tokenized into words only when a `$N` or `$name` placeholder needs them, and quotes that do not balance fall back to whitespace words, so a prompt is never refused for an apostrophe or its length. Limits, applied only to what is substituted: 16 KiB of arguments, 32 words, 1 MiB rendered. Substitution and its digests apply on every surface that resolves `/name`: `agent-loop run`, chat, and the shared ACP/SDK/Studio session.

The attribution frame stays true after substitution: it names the file and its sha256, the operator-supplied arguments and their sha256, and the rendered text's sha256, and states that the substituted text is user data. When only paths or `\$` were replaced, it says no operator argument was inserted and still gives the rendered text's sha256. For a directory skill it also names the directory and lists the skill's other files (see "A skill's other files"); nothing but `SKILL.md` is read into the prompt.

Intentional differences: no `` !`command` `` shell injection in prompt files (prompt text never runs commands; the page Skills says so on the card), no `context: fork`, no `hooks` or `agent` fields, and `allowed-tools` never grants.

### Change a skill on the page

The page of a skill that you accepted has the button **Change it** when the skill stands in AMC's own folder, and **Make my own copy** when it stands anywhere else. AMC never writes into the folder of another program.

The form changes the description, the text and the blanks. Every other line at the top stays, with its comments, and so does every other file. A signature on the skill does not come along, because it was made for the text before. Where the rules of an organisation allow signed skills only, AMC does not save a change.

You read the exact file, then type your password. Saving also accepts the new version. The version before goes to `<AMC home>/removed-skills`. To go back to it, take the new one out of use, then open the older one under **Stopped** and put it back. The signed row of evidence names both fingerprints and never holds the text.

**Add a blank** puts a gap into the text that you fill when you use the skill. Mark some words first, and the blank takes their place. Without marked words it goes where you wrote last. Where AMC sees a name, a mail address or a long number, **Make it a blank** does the same with one press. There are two kinds:

- A blank with a name, such as `$customer`. AMC writes the name into `arguments` and into `argument-hint`, so the page can say what belongs after the skill's name. `/offer "Rosa Lind"` puts `Rosa Lind` there. Several words for one blank go in quotes.
- All words after the name: `$ARGUMENTS`.

The form offers no blanks with a number, because `$5` in a text is an amount. A text that already uses `$0` or `$1` keeps them. **Try the blanks** shows what the AI reads. Without words after the name, the text stays as it is written.

`POST /api/v1/skills/{name}/text` takes `digest`, `about`, `text`, `blanks` and `password`, and `as` for a copy with a new name. It answers 409 when the files changed since you read them. `POST /api/v1/skills/check` says what stands in the way of a text and shows it with its blanks filled. It saves nothing and needs no password.

With Pro, a table shows the lines at the top and what AMC does with each: it follows it, shows it, does not do it, or does not know it.

### Review steps from a chat

A signed-in owner can use the first question and the last finished answer from
`GET /api/v1/native-tasks/{taskId}/draft?agentId=…` to prepare a skill. Opening the draft
saves nothing. An answer that is a numbered list of steps gets a field for each step. Every other
answer stays in one piece, as a text with blanks to fill in. The stars and number signs of Markdown
do not come along. Read and edit the words. A future chat may send them to an AI.
The editor can use `skillFromChat` and `keptSkillFile` in `console/assets/keptSkill.js`
to show the exact file as plain text, including the backslash before amounts such as $5.
Send the edited `name`, one-line `about`, `text` and owner `password` to `POST /api/v1/skills`
once. Clear the password after each attempt. Saving accepts the skill without running it.
