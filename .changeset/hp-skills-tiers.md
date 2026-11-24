---
"agent-maturity-compass": minor
---

Skills from Claude Code, with tiers and reviews (HP-29, HP-30, HP-33). AMC now also reads `~/.claude/skills` and, in a
trusted folder, the project's `.claude/skills`, below its own skill folders so they never hide a skill that loads
today. Every skill has a tier (signed by a key this machine's trust list admits, reviewed by a person at this exact
version, or unreviewed) and a digest over all its files. Skills from the new folders, from plugins, copied in by an
import, or written or changed by an agent load only when signed or reviewed; one whose text AMC's scan flags is
quarantined until a person reviews it. A skill written or changed during a session never loads in that session. The
model is told nothing about a skill that does not load. A skill's `paths` globs offer it to the model only after a
matching file was read or written. `amc skills add-plugin <folder>` reads a local Claude Code plugin's skills (its hooks,
servers and commands are listed, not started). `amc import <folder> --skills-and-settings` reports a Claude Code or
Codex folder's skills and settings and, with `--write`, copies the skills in as unreviewed; settings are never applied.
The organisation floor gains `extensions.unreviewedSkills: false` (only signed skills load). Each session records what
discovery decided, and `amc session show` lists offered, held and loaded skills with their tier. New commands:
`amc skills list`, `amc skills inbox`, `amc skills review`, `amc skills sign`, `amc skills add-plugin`. See
docs/NATIVE_SKILLS.md.

freeze-exception: SH-EXT — amc skills list, inbox, review, sign and add-plugin: the listing, review inbox, person's review, signing and local plugin commands built under HP-29 and HP-30 of the harness-papers plan
