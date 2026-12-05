# repair-seeds

Three constructed JavaScript repair tasks for `amc eval suite`. They are not recorded failures: they come from the
controlled repair corpus in `examples/harness-comparison` (`codingCases.json` and the cases in `codingOracle.mjs`),
moved into the suite format.

| Task | Fixture (`start/`) | Hidden oracle (`hidden/check.mjs`) | Reference (`reference/`) |
| --- | --- | --- | --- |
| `ranges` | a `normalizeRanges` that does not merge or validate | the `coding-range-normalization` cases | a working `normalizeRanges` |
| `quoted-csv` | a `parseCsv` that splits on commas and newlines | the `coding-quoted-csv` cases | a working `parseCsv` |
| `dependency-order` | an `orderDependencies` that sorts by id | the `coding-stable-dependencies` cases | a working `orderDependencies` |

Each oracle is a `tests` check in a `graderFixture`: it imports the attempt's `solution.mjs` and runs every case. Like every command check it runs only under a sandbox that enforces the grader
policy, or with `--unsafe-unconfined-graders`, which runs the agent's code with your user rights.

Check the suite's own answers with:

```
amc eval suite validate examples/eval-suites/repair-seeds/suite.yaml --unsafe-unconfined-graders
```

The tasks need `fs.read` and `fs.edit` or `fs.write`, and the agent cannot run the oracle itself (attempts have no
shell). The 15 to 50 tasks taken from real failures are still owed; these three seeds do not stand in for them, and no
pass rate for any model is given here.
