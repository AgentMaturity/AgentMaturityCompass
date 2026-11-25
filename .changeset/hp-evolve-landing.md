---
"agent-maturity-compass": minor
---

Agent evolution, part B (HP-37): landing an evolved persona through version approval. New commands:
- `amc evolve export` writes a signed evidence bundle in the evaluation workspace.
- `amc evolve trust add|list|remove` lets an owner pin an evaluation workspace's key and approve safety suites in the
  deployment workspace.
- `amc evolve propose` lands an IMPROVED persona as a new preset, `evolve-<loop>`, that a signed `block` update
  policy refuses until a quorum approves that exact version. First it checks the bundle against a pinned key, the
  evidence, the approved safety suite, the measured persona bytes and the measured base preset. It also refuses test
  cases an earlier proposal used.

When an owner requests approval for a session that ran the proposed preset, the version approval request binds a
digest of the review content: the full candidate persona, its line diff against the production persona and the
production harness diff, each line escaped for the terminal. `amc evolve show <loop> --approval <id>` prints exactly
that content. A session that ran the proposed preset under another agent or with an overriding flag gets no request.
Approving the new version supersedes the previous grant; going back needs a fresh quorum. The base preset must be the
one the agent's latest granted version ran. The review digest travels in two new optional fields of the version
review, `contentDigest` and `contentSchema`; a request without them is byte-identical to before. Forward-only: AMC
builds before this release refuse a version request that carries the fields. Evolve pins and proposals are admitted
strictly and anchored in AMC home's high-water state, so an older copy of the ledger reads as rolled back on that
machine; a machine without the record needs `--accept-unanchored-trust`. Only stub workflows are
verified; no real improvement has been measured. See docs/AGENT_EVOLUTION.md.

freeze-exception: SH-OBS — amc evolve export, amc evolve trust add|list|remove and amc evolve propose, the landing commands of the evolution loop built under HP-37 of the harness-papers plan (lead approval, lane design section 12.9)
