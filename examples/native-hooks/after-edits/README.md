# after-edits: scan the changed files after a turn

An after-edit check for `.amc/tools.yaml`. After a turn that changed files, AMC runs the checks listed under `tools.afterEdits.checks` (see `docs/AGENT_LOOP_CONTINUITY.md`). This one runs `scan-changes.cjs`, which lists the files changed in the git working tree since the last commit, plus untracked files, and looks in each for the same three things the hook examples refuse: a value in your key shapes, `eval(`, `new Function(` or a `document.cookie` assignment, and an import across a forbidden folder pair. It prints `file:line: what was found`, never the matched text, and exits 1 when it finds something. It exits 2 when it is not run in a git working tree.

After-edit checks run after the turn's edits. They report, and the agent is asked to fix a failing check once; they do not prevent the write. Use the `PreToolUse` hooks in the folders beside this one, or the built-in write-content guard, to refuse a write before it happens.

This folder is part of the AMC repository. It is not in the npm package.

## Install

1. Copy `scan-changes.cjs` to `tools/amc-scan-changes.cjs` in your repository. Do not put it under `.amc/`: a confined shell, which AMC uses to run the check, may not read that folder. The agent can edit files in `tools/` like any other file, so review changes to the script.
2. Merge the `afterEdits` block from `tools.yaml` under `tools` in `.amc/tools.yaml`, then sign the file again with `amc tools sign`.
3. Keep the `PATTERNS` and `FORBIDDEN` tables in step with the hooks you installed.

## Limits

- It scans files of at most 1 MiB and skips files with a NUL byte.
- It reads text, not a parse of the code: a match inside a string or a comment counts too.
- It sees what is in the working tree when it runs, so it also reports changes a person made, and it does not see a file that was changed and then committed during the turn.
