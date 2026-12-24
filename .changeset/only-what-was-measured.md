---
"agent-maturity-compass": minor
---

Reports say only what AMC measured or read, and AMC leaves the words of an owner in a file alone.

- **Not measured is not zero.** A run without question levels, or without any accepted evidence, has no score in `amc observe timeline`, on the page and in the API: `score`, `scorePercent`, `deltaPercent` and `integrityIndex` are `null`. The next change counts from the last run that was measured.
- **The transparency report reads the signed rules.** The kinds of action, the level of autonomy and "can take irreversible actions" come from the files that AMC applies to the agent, or read "Not known" when AMC cannot check one of them. The report shows the signed root only when it stands for the log that is there.
- **`amc run --fix` names steps that work.** Every command in the plan runs with the options it needs and names the agent. The plan carries a fingerprint, and AMC says that it is not signed.
- **Value and claims.** An event with runs of several agents counts for each of them. A run that is dated after its event counts half. The histogram of claims uses the same minimum as the assessment.
- **Policy waivers.** `POST /api/v1/policy/debt/add`, `amc policy-debt-add` and `amc debt-add` take how long a waiver lasts (`7d`, `12h`, `30m`) or a date in the future, and refuse everything else. The list shows what this workspace saved, with the id that adding it answered.
- **Files of an owner stay.** `amc fleet init`, `amc fleet trust-init`, `amc domain apply` and `amc guide --apply` change only what AMC wrote itself. When a file cannot be read, the command stops, names the file and says what to do. `amc domain apply --profile-out <path>` puts AMC's own operating profile beside a reviewed one. `amc fleet tag --owner --env` saves both or nothing.
- **An example that ended in the middle can be removed.** It reads as failed, and its owner removes it with one press.
- **An evidence check that cannot open protected details says why,** for example a locked vault, and never passes.
- **Private values in reports.** A report shows the two ends of a private value only when they are at most a fifth of it.
- For programs that use the SDK: `assertOwnerMode` refuses every name while a workspace runs for agents, `assertCommandAllowed` is new and asks the list of owner commands, and `runAutoAnswer` with `createPlan` answers `created: false` there. An address that a server cannot read is answered with 400.
