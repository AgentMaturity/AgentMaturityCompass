---
"agent-maturity-compass": minor
---

Harness record (HP-35). Every session now keeps one harness record: a small signed list that names, by fingerprint
or name, every part that shapes how the agent behaves (model and provider settings, system prompt, instruction files,
tools and policy files, compiled policy, hooks and whether they run, offered skills with their tier, MCP servers,
sub-agent definitions, the agent's files, the organisation floor's rules, folder trust, shell sandbox, loop settings
and the AMC version). Two sessions with the same harness digest ran the same harness. It is written when a session
opens and again on a resume when it changed, holds no prompt text, hook command or secret, and is shown by
`amc session show`, `amc agent-loop verify` and A4 Review. New commands: `amc harness show`, `amc harness diff` (names
exactly which parts differ between two sessions, digests or files) and `amc harness verify` (what no longer matches
this workspace). Resume, lifecycle approvals and A4 build fingerprints are unchanged; sessions from before read as
having no harness record. See docs/HARNESS_RECORD.md.

freeze-exception: SH-TRUST — amc harness show, diff and verify, the read-only commands for the harness record built under HP-35 of the harness-papers plan
