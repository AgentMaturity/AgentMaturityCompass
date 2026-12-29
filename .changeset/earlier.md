---
"agent-maturity-compass": minor
---

An older folder keeps its working rules until an owner signs a change. Choose **Review working rules** in Chat or run `amc rules update` to compare the rules.

Use `amc rules update --back` to review and restore the earlier rules. For scripts, `--json` shows the change and `--yes <digest>` signs that exact change. Where the rules require a named owner, that owner signs on the page.

freeze-exception: SH-UI - `amc rules update` lets an owner review, sign or restore working rules in the terminal.
