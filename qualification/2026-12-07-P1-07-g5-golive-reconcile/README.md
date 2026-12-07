# P1-07 / G5: go-live candidate reconciliation

Base: `origin/rtd/golive-1205` at `c8df877fe8eb9d980d0aaf0797a1400bef86ab8d`. Tested reconciliation: `025e1a393aec356c42366c13bc0f9b1748f0cb35`.

The candidate had already replaced stale explainability text for unsupported gates, corrected upgrade-plan task selection and its native L3 expectations, and scoped approval-mode checks to tool outcomes. The reconciliation keeps those fixes, explicitly checks that the delegated child write was recorded as allowed in simulation without a filesystem effect, and adds guidance for the verified L4 reviewer sampling and L5 independent attestation for AMC-5.29. Scoring, providers and the signed-evidence negative controls are unchanged. The [original qualification](../2026-12-01-P1-07/README.md) records the provider contracts and reachability tables. The [previous follow-up](../2026-12-06-P1-07-g5-scoring-followup/README.md) records the failures on main.

The r229 public methodology keeps its existing terminology and uses a commit-pinned [GitHub receipt link](https://github.com/AgentMaturity/AgentMaturityCompass/blob/cc7ddf5357c22cb3068d016c144ce3baac2c8749/qualification/2026-12-01-P1-07/README.md). GitHub returned HTTP 200; the public docs artifact test verified the link in the packaged methodology.

| Check | Reconciliation exit | Result |
|---|---:|---|
| Targeted Vitest | 0 | 12 files; 177 passed. The unchanged base had 174 passing tests in the same 12 files. |
| Lint | 0 | Lint contract and no-fabrication checks passed. |
| Typecheck | 0 | Source and standalone verifier. |
| Test typecheck | 0 | No TypeScript diagnostics. |
| Build | 0 | TypeScript, assets, kernel bundle, standalone API and verifier. |
| Gate reachability | 0 | 13 emitters, 4 maps, 337 audit emissions, 14 evaluated requirements. One question has an evaluated path through L3–L5 in both banks (244 default, 264 lifecycle). |
| Freeze | 0 | 1,513 CLI paths, 1,513 inventory paths, 41 station packs, 723 station questions. |
| Question bank export | 0 | Matches all 244 questions. |
| Architecture boundaries | 0 | No failures on the base or reconciliation. Line-budget configuration unchanged. |
| Docs drift | 0 | 400 files scanned, 288 public files checked, 4 logged exceptions. |
| Qualification | 0 | Counts and commands in the [receipt](receipt.json); the new receipt was validated separately. |

The first concurrent test run hit five 30-second test or hook timeouts while builds and typechecks were running. The first test typecheck was killed (137). The tests and test typecheck then passed in sequential local runs without changing the repository timeouts. The initial standalone gate and freeze probes ran before compilation finished and reported missing build output; both passed against the rebuilt checkout. No hosted CI was dispatched and the full suite was not run. G5 remains open pending merged evidence.
