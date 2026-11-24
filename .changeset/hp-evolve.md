---
"agent-maturity-compass": minor
---

Agent evolution, part A (HP-37, HP-38). New commands `amc evolve run` and `amc evolve show`. A loop proposes changes to
an agent's persona with a tool-less model editor that sees only training cases, checks each proposal (size, hidden
text, secrets, the production prompt composer), runs candidates on training cases and a required safety suite, picks
one winner on a select split (exploratory only), and looks at a test split once: an atomic claim spends those cases for
good, also across renamed or reformatted copies and interrupted runs. The verdict is one exact sign test over test case
families: `IMPROVED`, `NOT_IMPROVED`, `INCONCLUSIVE`, `ABSTAIN` (errors are never losses), `SAFETY_FAILED` or
`TEST_SPENT`, in a receipt `amc.evolve-receipt/v1` signed by the evaluation workspace, with `isolation: "same-user"`.
It changes nothing any agent runs; landing comes in a later release. Only stub workflows are verified; no real
improvement has been measured. The eval suite runner gains three options used only by evolve (a persona, opaque attempt
folders, a stub transport for attempts) and now removes attempt folders when an attempt throws. See
docs/AGENT_EVOLUTION.md.

freeze-exception: SH-OBS — amc evolve run and amc evolve show, the evaluation and receipt commands of the evolution loop built under HP-37 and HP-38 of the harness-papers plan (lead approval, lane design section 12.9)
