---
"agent-maturity-compass": patch
---

The skill scan now also flags key-shaped secrets and irreversible destructive commands, such as `rm -rf ~/` or `git push --force`, in any file of a skill folder, SKILL.md included. Such a skill is quarantined until a person reviews it with `amc skills review <name>`, even when it is signed, so a signed skill that holds one of these stops loading until it is reviewed.
