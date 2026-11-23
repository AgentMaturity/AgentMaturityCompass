---
"agent-maturity-compass": minor
---

The agent's shell commands are now checked one command at a time, and a person can scope the shell to named commands.

- Each command in a line (around `;`, `&&`, `||`, `|` and new lines) is checked against the deny patterns in `.amc/tools.yaml` after its quotes are removed, by the program's own name (`/bin/rm` counts as `rm`) and without leading `NAME=value` settings. So `r"m" -rf build`, `/bin/rm -rf build` and `bash -c 'rm -rf x'` are now refused where the default patterns refuse `rm -rf`. A deny pattern that is not a valid regular expression now refuses the tool's calls instead of being skipped.
- A shell command AMC cannot read (it uses `$`, backquotes, `<` or `>`, wildcards, brackets, `~`, a single `&`, a carriage return or a space character other than a plain space or tab, a backslash inside double quotes before another character (`grep "a\\.b"`; single quotes work), has an open quote, or is longer than 8,192 bytes) runs only when a person approved that call. Without an approval it is refused, with the reason in the session record (`amc session show`). With `--approval-mode default` it is asked about as before.
- New `allow.commands` list on the `bash` entry: when present, every command in a line must start with one of the listed commands. `git status` covers `git status --short` and never `git push`; `npm test` never covers `npm publish` or `npm test; rm -rf x`. It only narrows what the shell may run: listed commands still need every other check and approval.
- New `ruleExamples` on a tool entry: commands a rule must catch (`match`) and must not catch (`not_match`), for each `allow.commands` entry or deny pattern. They are checked whenever the file is read; `amc tools sign` refuses a file whose example disagrees with its rule and says which rule and which example. Files without examples read as before.
